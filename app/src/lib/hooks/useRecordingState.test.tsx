import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const listeners = new Map<string, (event: { payload: unknown }) => void>();
  return {
    startRecording: vi.fn(),
    stopRecording: vi.fn(),
    cancelRecording: vi.fn(),
    syncFnCaptureInput: vi.fn(async () => undefined),
    listeners,
    listen: vi.fn(async (event: string, handler: (event: { payload: unknown }) => void) => {
      listeners.set(event, handler);
      return () => listeners.delete(event);
    }),
    addEntry: vi.fn(),
    updateStats: vi.fn(),
  };
});

vi.mock('../dictation', () => ({
  startRecording: mocks.startRecording,
  stopRecording: mocks.stopRecording,
  cancelRecording: mocks.cancelRecording,
  syncFnCaptureInput: mocks.syncFnCaptureInput,
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: mocks.listen,
}));

vi.mock('../stats', () => ({
  updateStats: mocks.updateStats,
}));

import { useRecordingState } from './useRecordingState';

type RecordingState = ReturnType<typeof useRecordingState>;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

describe('useRecordingState transition ordering', () => {
  let container: HTMLDivElement;
  let root: Root;
  let current: RecordingState;

  beforeEach(async () => {
    vi.clearAllMocks();
    mocks.listeners.clear();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    function Harness() {
      current = useRecordingState({
        addEntry: mocks.addEntry,
        microphone: 'system_default',
      });
      return null;
    }

    await act(async () => {
      root.render(<Harness />);
    });
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    vi.useRealTimers();
    container.remove();
  });

  it('mirrors the start request microphone for Fn key-down capture once per change', async () => {
    expect(mocks.syncFnCaptureInput).toHaveBeenCalledWith('system_default', null);
    mocks.syncFnCaptureInput.mockClear();
    const probeContainer = document.createElement('div');
    const probeRoot = createRoot(probeContainer);
    function Probe({ microphone }: { microphone: string }) {
      useRecordingState({ addEntry: mocks.addEntry, microphone });
      return null;
    }
    await act(async () => probeRoot.render(<Probe microphone="system_default" />));
    await act(async () => probeRoot.render(<Probe microphone="system_default" />));
    expect(mocks.syncFnCaptureInput).toHaveBeenCalledOnce();
    await act(async () => probeRoot.render(<Probe microphone="usb-mic" />));
    expect(mocks.syncFnCaptureInput).toHaveBeenCalledTimes(2);
    expect(mocks.syncFnCaptureInput).toHaveBeenLastCalledWith('usb-mic', null);
    await act(async () => probeRoot.unmount());
  });

  // The property harness (`dictation-core/src/property`, D-S2b-13 (c)) relies on this: a
  // stop in `Recovering` is not a step a user can take, so a capture nobody took is not
  // recoverable by one.
  it('issues no stop or cancel IPC while the status is recovering', async () => {
    await act(async () => {
      mocks.listeners.get('recording-status-changed')?.({ payload: 'recovering' });
    });
    expect(current.status).toBe('recovering');

    await act(async () => current.handleStop());

    expect(mocks.stopRecording).not.toHaveBeenCalled();
    expect(mocks.cancelRecording).not.toHaveBeenCalled();
    expect(current.status).toBe('recovering');
  });

  // #486: in double-tap mode the hotkey arrives as a toggle. During cleanup it
  // must still send no IPC, but it may not be a silent no-op.
  it('shows the cleanup notice for a toggle while recovering, without any IPC', async () => {
    vi.useFakeTimers();
    await act(async () => {
      mocks.listeners.get('recording-status-changed')?.({ payload: 'recovering' });
    });

    await act(async () => current.toggleRecording('keyboard-7'));

    expect(mocks.startRecording).not.toHaveBeenCalled();
    expect(mocks.stopRecording).not.toHaveBeenCalled();
    expect(mocks.cancelRecording).not.toHaveBeenCalled();
    expect(current.status).toBe('recovering');
    expect(current.error).toBe('Microphone cleanup is still in progress. Try again when Murmur is ready.');

    // Recovery reaching Idle takes the notice away, as for a refused start.
    await act(async () => {
      mocks.listeners.get('recording-status-changed')?.({ payload: 'idle' });
    });
    expect(current.error).toBe('');
  });

  it('keeps a stall notice when a toggle arrives while recovering', async () => {
    await act(async () => {
      mocks.listeners.get('dictation-generation-started')?.({ payload: { recordingId: 7 } });
      mocks.listeners.get('recording-recovery-stalled')?.({ payload: {
        recordingId: 7, statusCode: 'microphone_cleanup_stalled', actionCode: 'restart_app',
      } });
      mocks.listeners.get('recording-status-changed')?.({ payload: 'recovering' });
    });
    expect(current.error).toContain('Restarting Murmur');

    await act(async () => current.toggleRecording());

    expect(current.error).toContain('Restarting Murmur');
    expect(mocks.startRecording).not.toHaveBeenCalled();
  });

  it('ignores a toggle while processing, with no notice and no IPC', async () => {
    await act(async () => {
      mocks.listeners.get('recording-status-changed')?.({ payload: 'processing' });
    });

    await act(async () => current.toggleRecording());

    expect(mocks.startRecording).not.toHaveBeenCalled();
    expect(mocks.stopRecording).not.toHaveBeenCalled();
    expect(current.error).toBe('');
  });

  it('cancels promptly while microphone initialization is still starting', async () => {
    mocks.startRecording.mockResolvedValueOnce({
      type: 'recording_starting',
      state: 'starting',
    });
    mocks.cancelRecording.mockResolvedValueOnce(undefined);

    await act(async () => current.handleStart());
    expect(current.status).toBe('starting');
    await act(async () => current.handleStop());

    expect(mocks.startRecording).toHaveBeenCalledOnce();
    expect(mocks.stopRecording).not.toHaveBeenCalled();
    expect(mocks.cancelRecording).toHaveBeenCalledOnce();
    await act(async () => {
      mocks.listeners.get('recording-status-changed')?.({ payload: 'recovering' });
      mocks.listeners.get('recording-status-changed')?.({ payload: 'idle' });
    });
    expect(current.status).toBe('idle');
  });

  it('cancels exactly the started generation when the hold is released while start is pending', async () => {
    const start = deferred<{ type: string; state: string; recordingId: number }>();
    mocks.startRecording.mockReturnValueOnce(start.promise);
    mocks.cancelRecording.mockResolvedValueOnce(undefined);

    let starting!: Promise<void>;
    await act(async () => {
      starting = current.handleHoldStart();
    });
    expect(current.status).toBe('idle');

    // The key comes up ~10ms after the delayed hold start: the stop arrives
    // before the start IPC has claimed ownership.
    await act(async () => current.handleStop());
    expect(mocks.cancelRecording).not.toHaveBeenCalled();
    expect(mocks.stopRecording).not.toHaveBeenCalled();

    await act(async () => {
      start.resolve({ type: 'recording_starting', state: 'starting', recordingId: 9 });
      await starting;
    });

    expect(mocks.cancelRecording).toHaveBeenCalledExactlyOnceWith(9);
    expect(mocks.stopRecording).not.toHaveBeenCalled();
    await act(async () => {
      mocks.listeners.get('recording-status-changed')?.({ payload: 'recovering' });
      mocks.listeners.get('recording-status-changed')?.({ payload: 'idle' });
    });
    expect(current.status).toBe('idle');
  });

  it('cancels a pending-start release even after readiness raced ahead of the response', async () => {
    const start = deferred<{ type: string; state: string; recordingId: number }>();
    mocks.startRecording.mockReturnValueOnce(start.promise);
    mocks.cancelRecording.mockResolvedValueOnce(undefined);

    let starting!: Promise<void>;
    await act(async () => {
      starting = current.handleHoldStart();
    });
    await act(async () => current.handleStop());
    await act(async () => {
      mocks.listeners.get('recording-status-changed')?.({ payload: 'starting' });
      mocks.listeners.get('recording-status-changed')?.({ payload: 'recording' });
      start.resolve({ type: 'recording_starting', state: 'starting', recordingId: 4 });
      await starting;
    });

    expect(mocks.cancelRecording).toHaveBeenCalledExactlyOnceWith(4);
  });

  it('does not let a late start response restore a generation already cancelled elsewhere', async () => {
    const start = deferred<{ type: string; state: string; recordingId: number }>();
    mocks.startRecording.mockReturnValueOnce(start.promise);

    let starting!: Promise<void>;
    await act(async () => {
      starting = current.handleHoldStart();
    });
    await act(async () => current.handleStop());
    // An external cancellation (Escape, overlay) ends generation 9 before
    // the start response arrives.
    await act(async () => {
      mocks.listeners.get('dictation-generation-started')?.({ payload: { recordingId: 9 } });
      mocks.listeners.get('recording-status-changed')?.({ payload: 'starting' });
      mocks.listeners.get('recording-status-changed')?.({ payload: 'recovering' });
      mocks.listeners.get('recording-status-changed')?.({ payload: 'idle' });
    });
    await act(async () => {
      start.resolve({ type: 'recording_starting', state: 'starting', recordingId: 9 });
      await starting;
    });

    expect(current.status).toBe('idle');
    expect(mocks.cancelRecording).not.toHaveBeenCalled();

    // The next generation's response is still applied.
    mocks.startRecording.mockResolvedValueOnce({
      type: 'recording_starting',
      state: 'starting',
      recordingId: 10,
    });
    await act(async () => current.handleHoldStart());
    expect(current.status).toBe('starting');
  });

  it('does not reuse a rejected keyboard token on the next toolbar start', async () => {
    mocks.startRecording.mockResolvedValueOnce({ type: 'busy_transcribing_file', state: 'idle' });
    await act(async () => current.toggleRecording('keyboard-42'));
    expect(mocks.startRecording).toHaveBeenNthCalledWith(1, 'system_default', 'toggle', null, 'keyboard-42');
    expect(current.status).toBe('idle');
    mocks.startRecording.mockResolvedValueOnce({ type: 'recording_starting', state: 'starting', recordingId: 43 });
    await act(async () => current.handleStart());
    expect(mocks.startRecording).toHaveBeenNthCalledWith(2, 'system_default', 'toggle', null, undefined);
  });

  it('a toolbar start racing a queued keyboard callback never acquires its token', async () => {
    const toolbar = deferred<{ type: string; state: string; recordingId: number }>();
    mocks.startRecording.mockReturnValueOnce(toolbar.promise);
    let toolbarStart!: Promise<void>;
    let keyboardStart!: Promise<void>;
    await act(async () => {
      toolbarStart = current.handleStart();
      keyboardStart = current.toggleRecording('queued-keyboard-44');
    });
    expect(mocks.startRecording).toHaveBeenCalledExactlyOnceWith('system_default', 'toggle', null, undefined);
    await act(async () => {
      toolbar.resolve({ type: 'recording_starting', state: 'starting', recordingId: 44 });
      await Promise.all([toolbarStart, keyboardStart]);
    });
    expect(mocks.startRecording).toHaveBeenCalledOnce();
  });

  it('does not let a start response overwrite an earlier readiness event', async () => {
    mocks.startRecording.mockImplementationOnce(async () => {
      mocks.listeners.get('recording-status-changed')?.({ payload: 'starting' });
      mocks.listeners.get('recording-status-changed')?.({ payload: 'recording' });
      return {
        type: 'recording_starting',
        state: 'starting',
      };
    });

    await act(async () => current.handleStart());

    expect(current.status).toBe('recording');
  });

  it('does not let a transform-owned supervisor response overwrite dictation idle', async () => {
    for (const type of ['audio_recovering', 'already_starting']) {
      mocks.startRecording.mockImplementationOnce(async () => {
        mocks.listeners.get('recording-status-changed')?.({ payload: 'starting' });
        mocks.listeners.get('recording-status-changed')?.({ payload: 'idle' });
        return {
          type,
          state: type === 'audio_recovering' ? 'recovering' : 'starting',
        };
      });

      await act(async () => current.handleStart());
      expect(current.status).toBe('idle');
    }
  });

  it('starts duration at readiness rather than start acceptance', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-28T16:00:00Z'));
    mocks.startRecording.mockResolvedValueOnce({
      type: 'recording_starting',
      state: 'starting',
    });

    await act(async () => current.handleStart());
    await act(async () => {
      vi.advanceTimersByTime(10_000);
    });
    expect(current.recordingDuration).toBe(0);

    await act(async () => {
      mocks.listeners.get('recording-status-changed')?.({ payload: 'recording' });
    });
    await act(async () => {
      vi.advanceTimersByTime(2_100);
    });
    expect(current.recordingDuration).toBe(2);
  });

  it('passes an explicit toggle trigger only for a hotkey toggle stop', async () => {
    mocks.stopRecording.mockResolvedValueOnce({ type: 'transcription', state: 'idle' })
      .mockResolvedValueOnce({ type: 'transcription', state: 'idle' });
    await act(async () => {
      mocks.listeners.get('recording-status-changed')?.({ payload: 'recording' });
    });
    await act(async () => current.toggleRecording());
    expect(mocks.stopRecording).toHaveBeenLastCalledWith('toggle');
    await act(async () => {
      mocks.listeners.get('recording-status-changed')?.({ payload: 'recording' });
    });
    await act(async () => current.handleStop());
    expect(mocks.stopRecording).toHaveBeenLastCalledWith('other');
  });

  it('records history and stats exactly once from the final completion event', async () => {
    mocks.startRecording.mockResolvedValueOnce({
      type: 'recording_starting',
      state: 'starting',
    });
    mocks.stopRecording.mockImplementationOnce(async () => {
      mocks.listeners.get('transcription-complete')?.({
        payload: {
          text: 'one final transcript',
          rawText: 'one final transcript',
          duration: 12,
          recording: {
            recordingId: 7,
            modelId: 'parakeet-v3',
            profileId: 'Editor',
            stages: [],
          },
        },
      });
      return {
        type: 'transcription',
        state: 'idle',
        text: 'one final transcript',
      };
    });

    await act(async () => current.handleStart());
    await act(async () => {
      mocks.listeners.get('recording-status-changed')?.({ payload: 'recording' });
    });
    await act(async () => current.handleStop());

    expect(mocks.addEntry).toHaveBeenCalledTimes(1);
    expect(mocks.addEntry).toHaveBeenCalledWith(
      'one final transcript',
      12,
      'recording',
      undefined,
      undefined,
      {
        rawText: 'one final transcript',
        recording: {
          recordingId: 7,
          modelId: 'parakeet-v3',
          profileId: 'Editor',
          stages: [],
        },
      },
    );
    expect(mocks.updateStats).toHaveBeenCalledTimes(1);
    expect(mocks.updateStats).toHaveBeenCalledWith('one final transcript', 12);
    expect(current.transcription).toBe('one final transcript');
  });

  it('counts stats once, even for a repeated completion', async () => {
    const payload = {
      text: 'words completed twice', duration: 8,
      recording: { recordingId: 81, modelId: 'parakeet-v3', profileId: null, stages: [] },
    };
    await act(async () => {
      mocks.listeners.get('transcription-complete')?.({ payload });
      mocks.listeners.get('transcription-complete')?.({ payload });
    });
    expect(mocks.updateStats).toHaveBeenCalledOnce();
    expect(mocks.updateStats).toHaveBeenCalledWith(payload.text, 8);
    expect(mocks.addEntry).toHaveBeenCalledOnce();
  });

  it('clears an older failure for a new generation and ignores delayed stale presentations', async () => {
    const initializationFailure = (recordingId: number) => ({
      recordingId,
      error: 'Microphone capture failed.',
      errorKind: 'backend_error',
      statusCode: 'microphone_initialization_failed',
      actionCode: 'retry',
    });

    await act(async () => {
      mocks.listeners.get('dictation-generation-started')?.({
        payload: { recordingId: 2 },
      });
      mocks.listeners.get('recording-initialization-failed')?.({
        payload: initializationFailure(2),
      });
    });
    expect(current.error).toBe('Microphone capture failed.');

    await act(async () => {
      mocks.listeners.get('dictation-generation-started')?.({
        payload: { recordingId: 3 },
      });
    });
    expect(current.error).toBe('');

    await act(async () => {
      mocks.listeners.get('recording-initialization-failed')?.({
        payload: initializationFailure(2),
      });
      mocks.listeners.get('recording-recovery-stalled')?.({
        payload: {
          recordingId: 2,
          statusCode: 'microphone_cleanup_stalled',
          actionCode: 'restart_app',
        },
      });
      mocks.listeners.get('recording-interrupted')?.({
        payload: {
          recordingId: 2,
          autoTranscribe: false,
          statusCode: 'microphone_interrupted',
          actionCode: 'retry',
        },
      });
    });
    expect(current.error).toBe('');
  });

  it('replaces the transcribing notice when an interruption reports the audio was lost', async () => {
    const interrupted = (extra: Record<string, unknown>) => ({
      payload: {
        recordingId: 5, statusCode: 'microphone_interrupted', ...extra,
      },
    });
    await act(async () => {
      mocks.listeners.get('dictation-generation-started')?.({ payload: { recordingId: 5 } });
      mocks.listeners.get('recording-interrupted')?.(interrupted({ autoTranscribe: true, actionCode: 'wait_for_partial_transcription' }));
    });
    expect(current.error).toContain('Murmur is transcribing the audio received so far');
    await act(async () => {
      mocks.listeners.get('recording-interrupted')?.(interrupted({
        autoTranscribe: false, actionCode: 'retry', reason: 'runtime_failure', audioLost: true,
      }));
    });
    expect(current.error).toBe(
      'Microphone capture was interrupted and the recording could not be transcribed. The audio was discarded.',
    );
  });

  describe('audioLost for an older recording after a newer one started', () => {
    const lost = {
      recordingId: 5, autoTranscribe: false, reason: 'runtime_failure', audioLost: true,
      statusCode: 'microphone_interrupted', actionCode: 'retry',
    };
    const LOST = 'Microphone capture was interrupted and the recording could not be transcribed. The audio was discarded.';

    it('tells the user the older recording was lost', async () => {
      await act(async () => {
        mocks.listeners.get('dictation-generation-started')?.({ payload: { recordingId: 5 } });
        mocks.listeners.get('dictation-generation-started')?.({ payload: { recordingId: 6 } });
        mocks.listeners.get('recording-interrupted')?.({ payload: lost });
      });
      expect(current.error).toBe(LOST);
    });

    it('never replaces a notice that belongs to the newer recording', async () => {
      await act(async () => {
        mocks.listeners.get('dictation-generation-started')?.({ payload: { recordingId: 5 } });
        mocks.listeners.get('dictation-generation-started')?.({ payload: { recordingId: 6 } });
        mocks.listeners.get('recording-initialization-failed')?.({ payload: {
          recordingId: 6, error: 'Microphone capture failed.', errorKind: 'backend_error',
          statusCode: 'microphone_initialization_failed', actionCode: 'retry',
        } });
        mocks.listeners.get('recording-interrupted')?.({ payload: lost });
      });
      expect(current.error).toBe('Microphone capture failed.');
    });
  });

  it('keeps the smart destination scoped to the active recording generation', async () => {
    await act(async () => {
      mocks.listeners.get('recording-status-changed')?.({ payload: 'recording' });
      mocks.listeners.get('dictation-generation-started')?.({
        payload: { recordingId: 10 },
      });
      mocks.listeners.get('smart-destination-selected')?.({
        payload: { recordingId: 10, status: 'current', appName: 'T3 Code' },
      });
    });
    expect(current.smartDestinationStatus).toBe('current');
    expect(current.smartDestinationAppName).toBe('T3 Code');

    await act(async () => {
      mocks.listeners.get('smart-destination-selected')?.({
        payload: { recordingId: 9, status: 'recent', appName: 'Old App' },
      });
    });
    expect(current.smartDestinationStatus).toBe('current');
    expect(current.smartDestinationAppName).toBe('T3 Code');

    await act(async () => {
      mocks.listeners.get('dictation-generation-started')?.({
        payload: { recordingId: 11 },
      });
    });
    expect(current.smartDestinationStatus).toBeNull();
    expect(current.smartDestinationAppName).toBeNull();

    await act(async () => {
      mocks.listeners.get('smart-destination-selected')?.({
        payload: { recordingId: 11, status: 'unavailable', appName: 'Ignored App' },
      });
      mocks.listeners.get('recording-status-changed')?.({ payload: 'processing' });
    });
    expect(current.smartDestinationStatus).toBe('unavailable');
    expect(current.smartDestinationAppName).toBeNull();

    await act(async () => {
      mocks.listeners.get('recording-cancelled')?.({ payload: { recordingId: 11 } });
      mocks.listeners.get('smart-destination-selected')?.({
        payload: { recordingId: 11, status: 'recent' },
      });
    });
    expect(current.smartDestinationStatus).toBeNull();
    expect(current.smartDestinationAppName).toBeNull();

    await act(async () => {
      mocks.listeners.get('dictation-generation-started')?.({
        payload: { recordingId: 12 },
      });
      mocks.listeners.get('smart-destination-selected')?.({
        payload: { recordingId: 12, status: 'recent' },
      });
      mocks.listeners.get('recording-status-changed')?.({ payload: 'idle' });
      mocks.listeners.get('smart-destination-selected')?.({
        payload: { recordingId: 12, status: 'current' },
      });
    });
    expect(current.smartDestinationStatus).toBeNull();
    expect(current.smartDestinationAppName).toBeNull();
  });

  it('disposes the smart destination listeners on unmount', async () => {
    await act(async () => root.unmount());
    expect(mocks.listeners.has('smart-destination-selected')).toBe(false);
    expect(mocks.listeners.has('recording-cancelled')).toBe(false);
    root = createRoot(container);
  });

  it('keeps teardown guidance after final delivery and clears it independently of the result', async () => {
    await act(async () => {
      mocks.listeners.get('dictation-generation-started')?.({ payload: { recordingId: 20 } });
      mocks.listeners.get('recording-status-changed')?.({ payload: 'processing' });
      mocks.listeners.get('transcription-complete')?.({ payload: { text: 'Synthetic final result.', duration: 1 } });
      mocks.listeners.get('recording-status-changed')?.({ payload: 'idle' });
      mocks.listeners.get('recording-recovery-stalled')?.({ payload: {
        recordingId: 20, statusCode: 'microphone_cleanup_stalled', actionCode: 'restart_app',
      } });
    });
    expect(current.transcription).toBe('Synthetic final result.');
    expect(current.error).toContain('Restarting Murmur');
    await act(async () => {
      mocks.listeners.get('recording-status-changed')?.({ payload: 'idle' });
      mocks.listeners.get('recording-cleanup-finished')?.({ payload: { recordingId: 19 } });
    });
    expect(current.error).toContain('Restarting Murmur');
    await act(async () => {
      mocks.listeners.get('recording-cleanup-finished')?.({ payload: { recordingId: 20 } });
    });
    expect(current.error).toBe('');
    expect(current.transcription).toBe('Synthetic final result.');
    expect(current.status).toBe('idle');
  });

  it('cleanup completion preserves Processing and newer delivery errors', async () => {
    await act(async () => {
      mocks.listeners.get('dictation-generation-started')?.({ payload: { recordingId: 21 } });
      mocks.listeners.get('recording-status-changed')?.({ payload: 'processing' });
      mocks.listeners.get('recording-recovery-stalled')?.({ payload: {
        recordingId: 21, statusCode: 'microphone_cleanup_stalled', actionCode: 'restart_app',
      } });
      mocks.listeners.get('auto-paste-failed')?.({ payload: 'Synthetic paste failure.' });
      mocks.listeners.get('recording-cleanup-finished')?.({ payload: { recordingId: 21 } });
    });
    expect(current.status).toBe('processing');
    expect(current.error).toBe('Synthetic paste failure.');
  });

  it('clears the matching cleanup notice when recovery returns to idle', async () => {
    mocks.startRecording.mockResolvedValueOnce({
      type: 'audio_recovering',
      state: 'recovering',
    });

    await act(async () => current.handleStart());
    expect(current.error).toBe('Microphone cleanup is still in progress. Try again when Murmur is ready.');

    await act(async () => {
      mocks.listeners.get('recording-status-changed')?.({ payload: 'recovering' });
      mocks.listeners.get('recording-status-changed')?.({ payload: 'idle' });
    });

    expect(current.status).toBe('idle');
    expect(current.error).toBe('');
  });

  // A start refused during the retiring capture's cleanup leaves the app Idle and
  // publishes no status, so nothing takes the notice away through the status path.
  describe('the notice for a start refused during cleanup', () => {
    const refusedStart = async () => {
      mocks.startRecording.mockResolvedValueOnce({ type: 'audio_recovering', state: 'recovering' });
      await act(async () => current.handleStart());
      expect(current.status).toBe('idle');
      expect(current.error).toBe('Microphone cleanup is still in progress. Try again when Murmur is ready.');
    };

    it('clears when the recording\'s cleanup finishes, with no status change', async () => {
      await refusedStart();
      await act(async () => {
        mocks.listeners.get('recording-cleanup-finished')?.({ payload: { recordingId: 7 } });
      });
      expect(current.error).toBe('');
      expect(current.status).toBe('idle');
    });

    it('expires on its own when no signal follows the owner clearing', async () => {
      vi.useFakeTimers();
      await refusedStart();
      await act(async () => { vi.advanceTimersByTime(4_900); });
      expect(current.error).toContain('Microphone cleanup is still in progress');
      await act(async () => { vi.advanceTimersByTime(200); });
      expect(current.error).toBe('');
      expect(current.status).toBe('idle');
    });

    it('does not overwrite an active stall notice, and the timer cannot drop it', async () => {
      vi.useFakeTimers();
      await act(async () => {
        mocks.listeners.get('dictation-generation-started')?.({ payload: { recordingId: 7 } });
        mocks.listeners.get('recording-recovery-stalled')?.({ payload: {
          recordingId: 7, statusCode: 'microphone_cleanup_stalled', actionCode: 'restart_app',
        } });
      });
      expect(current.error).toContain('Restarting Murmur');
      mocks.startRecording.mockResolvedValueOnce({ type: 'audio_recovering', state: 'recovering' });
      await act(async () => current.handleStart());
      expect(current.error).toContain('Restarting Murmur');
      await act(async () => { vi.advanceTimersByTime(20_000); });
      expect(current.error).toContain('Restarting Murmur');
      await act(async () => {
        mocks.listeners.get('recording-cleanup-finished')?.({ payload: { recordingId: 7 } });
      });
      expect(current.error).toBe('');
    });

    it('keeps the stall notice when it arrives after a refusal whose timer is pending', async () => {
      vi.useFakeTimers();
      await refusedStart();
      await act(async () => {
        mocks.listeners.get('dictation-generation-started')?.({ payload: { recordingId: 7 } });
        mocks.listeners.get('recording-recovery-stalled')?.({ payload: {
          recordingId: 7, statusCode: 'microphone_cleanup_stalled', actionCode: 'restart_app',
        } });
      });
      await act(async () => { vi.advanceTimersByTime(10_000); });
      expect(current.error).toContain('Restarting Murmur');
    });

    it('re-arms on each refused press and clears on recording-cleanup-finished', async () => {
      vi.useFakeTimers();
      await refusedStart();
      await act(async () => { vi.advanceTimersByTime(4_000); });
      await refusedStart();
      // The first press's timer would have fired at 5 s; the second re-armed it.
      await act(async () => { vi.advanceTimersByTime(4_000); });
      expect(current.error).toContain('Microphone cleanup is still in progress');
      await act(async () => {
        mocks.listeners.get('recording-cleanup-finished')?.({ payload: { recordingId: 7 } });
      });
      expect(current.error).toBe('');
      await act(async () => { vi.advanceTimersByTime(10_000); });
      expect(current.error).toBe('');
    });

    it('does not expire a newer distinct error', async () => {
      vi.useFakeTimers();
      await refusedStart();
      await act(async () => { vi.advanceTimersByTime(3_000); });
      await act(async () => {
        mocks.listeners.get('file-output-failed')?.({ payload: 'Saving the transcript failed.' });
      });
      // The refusal's expiry fires at 5 s and must leave the newer notice alone.
      await act(async () => { vi.advanceTimersByTime(3_000); });
      expect(current.error).toBe('Saving the transcript failed.');
    });
  });

  it('dismisses the current notice while allowing a later distinct error', async () => {
    mocks.startRecording.mockResolvedValueOnce({
      type: 'busy_benchmarking',
      state: 'idle',
    });
    await act(async () => current.handleStart());
    expect(current.error).toBe('Wait for the benchmark to finish.');

    await act(async () => current.dismissError());
    expect(current.error).toBe('');

    await act(async () => {
      mocks.listeners.get('auto-paste-failed')?.({ payload: 'Murmur could not paste into this app.' });
    });
    expect(current.error).toBe('Murmur could not paste into this app.');
    expect(current.canRetryDelivery).toBe(false);
    await act(async () => {
      mocks.listeners.get('dictation-delivery-outcome')?.({
        payload: { recordingId: 1, outcome: 'clipboardOnly' },
      });
    });
    expect(current.canRetryDelivery).toBe(true);
  });

  it('does not offer Paste Last when the delivery target app was never identified', async () => {
    await act(async () => {
      mocks.listeners.get('auto-paste-failed')?.({ payload: 'App focus changed. Text is in your clipboard.' });
      mocks.listeners.get('dictation-delivery-outcome')?.({
        payload: { recordingId: 3, outcome: 'clipboardOnly', retryable: false },
      });
    });
    expect(current.error).toBe('App focus changed. Text is in your clipboard.');
    expect(current.canRetryDelivery).toBe(false);
  });

  it('does not offer Paste Last for an unconfirmed delivery failure', async () => {
    await act(async () => {
      mocks.listeners.get('auto-paste-failed')?.({ payload: 'Check the clipboard before pasting.' });
      mocks.listeners.get('dictation-delivery-outcome')?.({
        payload: { recordingId: 2, outcome: 'unconfirmed' },
      });
    });
    expect(current.error).toBe('Check the clipboard before pasting.');
    expect(current.canRetryDelivery).toBe(false);
  });

  it('does not let a stale start response resurrect an error after dismissal', async () => {
    const pending = deferred<{ type: string; state: string }>();
    mocks.startRecording.mockReturnValueOnce(pending.promise);

    let start!: Promise<void>;
    await act(async () => {
      start = current.handleStart();
      await Promise.resolve();
      current.dismissError();
    });
    await act(async () => {
      pending.resolve({ type: 'audio_recovering', state: 'recovering' });
      await start;
    });

    expect(current.error).toBe('');
  });

  it('keeps a newer distinct error when an older async response resolves', async () => {
    const pending = deferred<{ type: string; state: string }>();
    mocks.startRecording.mockReturnValueOnce(pending.promise);

    let start!: Promise<void>;
    await act(async () => {
      start = current.handleStart();
      await Promise.resolve();
      mocks.listeners.get('file-output-failed')?.({ payload: 'Saving the transcript failed.' });
    });
    expect(current.error).toBe('Saving the transcript failed.');

    await act(async () => {
      pending.resolve({ type: 'busy_benchmarking', state: 'idle' });
      await start;
    });
    expect(current.error).toBe('Saving the transcript failed.');
  });

  it('clears the busy-meeting conflict error once meeting capture returns to idle, without clearing unrelated errors', async () => {
    const busyContainer = document.createElement('div');
    const busyRoot = createRoot(busyContainer);
    let busyState!: RecordingState;
    function BusyHarness({ meetingBusy }: { meetingBusy: boolean }) {
      busyState = useRecordingState({
        addEntry: mocks.addEntry,
        microphone: 'system_default',
        meetingBusy,
      });
      return null;
    }

    await act(async () => busyRoot.render(<BusyHarness meetingBusy={true} />));
    mocks.startRecording.mockResolvedValueOnce({ type: 'busy_meeting', state: 'idle' });
    await act(async () => {
      await busyState.handleStart();
    });
    expect(busyState.error).toBe('Stop the meeting capture before starting dictation.');

    await act(async () => busyRoot.render(<BusyHarness meetingBusy={false} />));
    expect(busyState.error).toBe('');

    // Unrelated errors must stay visible when meetingBusy toggles to false.
    await act(async () => busyRoot.render(<BusyHarness meetingBusy={true} />));
    mocks.startRecording.mockResolvedValueOnce({ type: 'error', state: 'idle', error: 'Microphone unavailable' });
    await act(async () => {
      await busyState.handleStart();
    });
    expect(busyState.error).toBe('Microphone unavailable');
    await act(async () => busyRoot.render(<BusyHarness meetingBusy={false} />));
    expect(busyState.error).toBe('Microphone unavailable');
    await act(async () => busyRoot.unmount());
  });

  describe('audio level while the window is hidden', () => {
    let visibility: PropertyDescriptor | undefined;
    const setVisibility = (state: 'visible' | 'hidden') => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
    };
    beforeEach(() => { visibility = Object.getOwnPropertyDescriptor(document, 'visibilityState'); });
    afterEach(() => {
      if (visibility) Object.defineProperty(document, 'visibilityState', visibility);
      else delete (document as unknown as Record<string, unknown>).visibilityState;
    });

    it('updates the level while visible', async () => {
      setVisibility('visible');
      await act(async () => mocks.listeners.get('audio-level')?.({ payload: 0.04 }));
      expect(current.audioLevel).toBe(0.04);
    });

    it('does not re-render App-level state for audio-level events while hidden', async () => {
      setVisibility('visible');
      await act(async () => mocks.listeners.get('audio-level')?.({ payload: 0.04 }));
      let renders = 0;
      const countingContainer = document.createElement('div');
      const countingRoot = createRoot(countingContainer);
      function Counter() {
        useRecordingState({ addEntry: mocks.addEntry, microphone: 'system_default' });
        renders += 1;
        return null;
      }
      await act(async () => countingRoot.render(<Counter />));
      const baseline = renders;
      setVisibility('hidden');
      await act(async () => {
        for (let i = 0; i < 20; i += 1) mocks.listeners.get('audio-level')?.({ payload: 0.01 * i });
      });
      expect(renders).toBe(baseline);
      setVisibility('visible');
      await act(async () => mocks.listeners.get('audio-level')?.({ payload: 0.09 }));
      expect(renders).toBe(baseline + 1);
      await act(async () => countingRoot.unmount());
    });

    it('updates audioLevelRef with zero React re-renders when emitAudioLevelState is false', async () => {
      setVisibility('visible');
      let renders = 0;
      let latestRef: { current: number } | null = null;
      const refContainer = document.createElement('div');
      const refRoot = createRoot(refContainer);
      function RefConsumer() {
        const state = useRecordingState({
          addEntry: mocks.addEntry,
          microphone: 'system_default',
          emitAudioLevelState: false,
        });
        latestRef = state.audioLevelRef;
        renders += 1;
        return null;
      }
      await act(async () => refRoot.render(<RefConsumer />));
      const baseline = renders;
      await act(async () => {
        for (let i = 1; i <= 20; i += 1) mocks.listeners.get('audio-level')?.({ payload: 0.01 * i });
      });
      expect(renders).toBe(baseline);
      expect(latestRef!.current).toBeCloseTo(0.2);
      await act(async () => refRoot.unmount());
    });
  });
});
