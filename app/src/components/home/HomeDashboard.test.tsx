import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const native = vi.hoisted(() => ({ openSettings: vi.fn() }));
vi.mock('../../lib/dictation', () => ({ openMicrophoneSettings: native.openSettings }));

import { HOME_DONE_MS, HomeRecordingBar } from './HomeRecordingBar';
describe('home dashboard interactions', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  it('keeps file import available even when dictation is unavailable', async () => {
    const onTranscribeFile = vi.fn();
    await act(async () => root.render(
      <HomeRecordingBar status="idle" initialized recordingDuration={0} audioLevel={0}
        triggerKey="shift_l" recordingMode="both" meetingPhase="idle" microphonePermission="denied"
        onRecord={vi.fn()} onStop={vi.fn()} onTranscribeFile={onTranscribeFile} />,
    ));
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Transcribe file…"]')!.click());
    expect(onTranscribeFile).toHaveBeenCalledOnce();
  });

  it('keeps the dock shortcut in sync with the recording gesture', async () => {
    const onRecord = vi.fn();
    const onStop = vi.fn();
    const renderBar = async (
      status: 'idle' | 'recording' | 'processing' | 'recovering',
      recordingMode: 'hold_down' | 'double_tap' | 'both' = 'hold_down',
    ) => {
      await act(async () => root.render(
        <HomeRecordingBar
          status={status}
          initialized
          recordingDuration={12}
          audioLevel={0.04}
          triggerKey="shift_l"
          recordingMode={recordingMode}
          meetingPhase="idle"
          onRecord={onRecord}
          onStop={onStop}
        />,
      ));
    };

    await renderBar('idle');
    expect(container.querySelectorAll('button')).toHaveLength(1);
    expect(container.textContent).toContain('Dictate');
    expect(container.querySelector('button')?.title).toContain('Hold ⇧ Left Shift in any app');
    const startLabel = container.querySelector<HTMLElement>('.home-talk-title strong');
    expect(startLabel?.closest('button')?.dataset.testid).toBe('home-record-button');
    await act(async () => startLabel?.click());
    expect(onRecord).toHaveBeenCalledOnce();

    await renderBar('idle', 'double_tap');
    expect(container.querySelector('button')?.title).toContain('Double-tap ⇧ Left Shift in any app');
    await renderBar('idle', 'both');
    expect(container.querySelector('button')?.title).toContain('Hold or double-tap ⇧ Left Shift in any app');

    await renderBar('recording');
    const record = container.querySelector('[data-testid="home-record-button"]') as HTMLButtonElement;
    expect(record.getAttribute('aria-label')).toBeNull();
    expect(record.querySelector('.home-talk-hint')?.textContent).toBe('Click to stop');
    expect(record.querySelector('.home-talk-title [aria-hidden="true"]')?.textContent).toContain('0:12');
    expect(container.textContent).toContain('Listening · 0:12');
    await act(async () => container.querySelector<HTMLElement>('.home-talk-hint')?.click());
    expect(onStop).toHaveBeenCalledOnce();
    expect(container.querySelectorAll('.home-record-waveform svg path')).toHaveLength(1);

    await renderBar('recovering');
    expect(container.textContent).toContain('Reconnecting your microphone…');
    expect((container.querySelector('[data-testid="home-record-button"]') as HTMLButtonElement).disabled).toBe(true);
  });

  it('plays a brief check only when a transcribed dictation lands', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      const renderBar = (status: 'idle' | 'recording' | 'processing', latest: string | null) => act(async () => root.render(
        <HomeRecordingBar status={status} initialized recordingDuration={3} audioLevel={0} triggerKey="shift_l"
          recordingMode="hold_down" meetingPhase="idle" onRecord={() => {}} onStop={() => {}} latestDictationId={latest} />,
      ));
      const done = () => container.querySelector('.home-talk')?.hasAttribute('data-done') ?? false;
      // History loading (or an import) changes the newest id without a dictation: no check.
      await renderBar('idle', null);
      await renderBar('idle', 'a');
      expect(done()).toBe(false);

      await renderBar('recording', 'a');
      await renderBar('processing', 'a');
      await renderBar('idle', 'b');
      expect(done()).toBe(true);
      expect(container.querySelector('.home-talk-check')).not.toBeNull();
      expect(container.querySelector('.home-talk-button .murmur-wave')).toBeNull();
      // Never the text: only a check and a short screen-reader note.
      expect(container.querySelector('.home-talk-text')?.textContent).toContain('Dictation saved');
      await act(async () => { vi.advanceTimersByTime(HOME_DONE_MS); });
      expect(done()).toBe(false);
      expect(container.querySelector('.home-talk-button .murmur-wave')).not.toBeNull();

      // A new recording takes the button back at once.
      await renderBar('processing', 'b');
      await renderBar('idle', 'c');
      expect(done()).toBe(true);
      await renderBar('recording', 'c');
      expect(done()).toBe(false);
      // The entry may trail the status by a moment and still counts...
      await renderBar('processing', 'c');
      await renderBar('idle', 'c');
      await act(async () => { vi.advanceTimersByTime(500); });
      await renderBar('idle', 'd');
      expect(done()).toBe(true);
      await act(async () => { vi.advanceTimersByTime(HOME_DONE_MS); });
      // ...but a transcription that produced nothing leaves no armed check behind.
      await renderBar('processing', 'd');
      await renderBar('idle', 'd');
      await act(async () => { vi.advanceTimersByTime(5_000); });
      await renderBar('idle', 'e');
      expect(done()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('uses confirmed denial for inline recovery and calls the native Settings route', async () => {
    const onRecord = vi.fn();
    const render = async (permission: 'denied' | 'unknown' | 'notDetermined' | 'granted') => {
      await act(async () => root.render(<HomeRecordingBar status="idle" initialized recordingDuration={0}
        audioLevel={0} triggerKey="shift_l" recordingMode="hold_down" meetingPhase="idle"
        microphonePermission={permission} onRecord={onRecord} onStop={vi.fn()} />));
    };
    native.openSettings.mockResolvedValue(undefined);
    await render('denied');
    expect(container.querySelector<HTMLButtonElement>('.home-talk-action')?.disabled).toBe(true);
    const recovery = container.querySelector<HTMLButtonElement>('.home-mic-recovery-copy button')!;
    await act(async () => recovery.click());
    expect(native.openSettings).toHaveBeenCalledOnce();
    expect(onRecord).not.toHaveBeenCalled();
    native.openSettings.mockRejectedValueOnce(new Error('unavailable'));
    await act(async () => recovery.click());
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Privacy & Security');
    for (const permission of ['unknown', 'notDetermined', 'granted'] as const) {
      await render(permission);
      expect(container.querySelector('.home-mic-recovery')).toBeNull();
      expect(container.querySelector<HTMLButtonElement>('[data-testid="home-record-button"]')?.disabled).toBe(false);
    }
  });

  it.each([
    ['current', 'Current text field'],
    ['recent', 'Recent text field'],
    ['unavailable', 'Clipboard only'],
  ] as const)('shows the %s smart destination while recording and processing', async (smartDestinationStatus, label) => {
    const renderBar = async (status: 'recording' | 'processing' | 'idle') => {
      await act(async () => root.render(
        <HomeRecordingBar
          status={status}
          initialized
          recordingDuration={12}
          audioLevel={0.04}
          smartDestinationStatus={smartDestinationStatus}
          triggerKey="shift_l"
          recordingMode="hold_down"
          meetingPhase="idle"
          onRecord={vi.fn()}
          onStop={vi.fn()}
        />,
      ));
    };

    await renderBar('recording');
    expect(container.querySelector('.home-talk-destination')?.textContent).toBe(label);
    expect(container.querySelector('.home-talk-destination')?.getAttribute('aria-label'))
      .toBe(`Destination: ${label}`);

    await renderBar('processing');
    expect(container.querySelector('.home-talk-destination')?.textContent).toBe(label);

    await renderBar('idle');
    expect(container.querySelector('.home-talk-destination')).toBeNull();
  });

  it('names a verified destination app without naming clipboard-only delivery', async () => {
    const renderBar = async (smartDestinationStatus: 'recent' | 'unavailable') => {
      await act(async () => root.render(
        <HomeRecordingBar
          status="recording"
          initialized
          recordingDuration={12}
          audioLevel={0.04}
          smartDestinationStatus={smartDestinationStatus}
          smartDestinationAppName="T3 Code"
          triggerKey="shift_l"
          recordingMode="hold_down"
          meetingPhase="idle"
          onRecord={vi.fn()}
          onStop={vi.fn()}
        />,
      ));
    };

    await renderBar('recent');
    expect(container.querySelector('.home-talk-destination')?.textContent).toBe('To T3 Code');

    await renderBar('unavailable');
    expect(container.querySelector('.home-talk-destination')?.textContent).toBe('Clipboard only');
  });
});
