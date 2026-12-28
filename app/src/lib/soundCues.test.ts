// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { CUE_PLAYOUT_MARGIN_MS, clampCueVolume, cueDurationMs, playSoundCue } from './soundCues';

describe('sound cues', () => {
  it('clamps persisted and preview volume to a bounded percentage', () => {
    expect(clampCueVolume(-2)).toBe(0);
    expect(clampCueVolume(42.6)).toBe(43);
    expect(clampCueVolume(500)).toBe(100);
    expect(clampCueVolume(Number.NaN)).toBe(45);
  });

  it('schedules output nodes without accepting or returning microphone samples', () => {
    const oscillator = {
      type: 'sine',
      frequency: { setValueAtTime: vi.fn() },
      connect: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
    };
    const gain = {
      gain: {
        setValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
      },
      connect: vi.fn(),
    };
    class FakeAudioContext {
      currentTime = 1;
      destination = {};
      createOscillator = () => oscillator;
      createGain = () => gain;
      state = 'suspended';
      resume = vi.fn(async () => {});
      suspend = vi.fn(async () => {});
      close = vi.fn(async () => {});
    }
    vi.stubGlobal('AudioContext', FakeAudioContext);
    expect(playSoundCue.length).toBe(2);
    expect(playSoundCue('start', 45)).toBeInstanceOf(Promise);
    expect(oscillator.start).toHaveBeenCalledOnce();
    expect(gain.connect).toHaveBeenCalledWith(expect.anything());
    vi.unstubAllGlobals();
  });

  it('creates no audio context or output nodes at zero volume, and settles at once', async () => {
    const AudioContext = vi.fn();
    vi.stubGlobal('AudioContext', AudioContext);
    await expect(playSoundCue('failure', 0)).resolves.toBeUndefined();
    expect(AudioContext).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  function fakeContext(outputLatency: number) {
    const oscillators: Array<{ onended: (() => void) | null }> = [];
    const calls: string[] = [];
    let created = 0;
    const close = vi.fn(async () => { calls.push('close'); });
    const suspend = vi.fn(async () => { calls.push('suspend'); });
    const resume = vi.fn(async () => { calls.push('resume'); });
    class FakeAudioContext {
      constructor() { created += 1; }
      state = 'running';
      currentTime = 0;
      outputLatency = outputLatency;
      baseLatency = 0;
      destination = {};
      createOscillator = () => {
        const oscillator = {
          type: 'sine', onended: null, frequency: { setValueAtTime: vi.fn() },
          connect: vi.fn(), start: vi.fn(), stop: vi.fn(),
        };
        oscillators.push(oscillator);
        return oscillator;
      };
      createGain = () => ({ gain: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() }, connect: vi.fn() });
      close = close;
      suspend = suspend;
      resume = resume;
    }
    vi.stubGlobal('AudioContext', FakeAudioContext);
    return { oscillators, close, suspend, resume, calls, created: () => created };
  }

  it('settles only after the last tone ends on the audio clock plus output latency and margin', async () => {
    vi.useFakeTimers();
    try {
      const { oscillators, close, suspend } = fakeContext(0.012);
      let settled = false;
      void playSoundCue('success', 45).then(() => { settled = true; });
      // Two tones; the later-ending one owns the play-out signal.
      expect(oscillators).toHaveLength(2);
      expect(oscillators[0].onended).toBeNull();
      await vi.advanceTimersByTimeAsync(500);
      expect(settled).toBe(false);
      oscillators[1].onended?.();
      await vi.advanceTimersByTimeAsync(12 + CUE_PLAYOUT_MARGIN_MS - 1);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(settled).toBe(true);
      expect(suspend).toHaveBeenCalledOnce();
      expect(close).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  const PLAYED_OUT_MS = CUE_PLAYOUT_MARGIN_MS + 1;

  it('plays every cue through one context, suspended in between', async () => {
    vi.useFakeTimers();
    try {
      const { oscillators, calls, created } = fakeContext(0);
      for (let cue = 0; cue < 5; cue += 1) {
        const played = playSoundCue('start', 45);
        oscillators[cue].onended?.();
        await vi.advanceTimersByTimeAsync(PLAYED_OUT_MS);
        await played;
      }
      expect(created()).toBe(1);
      expect(calls).toEqual(Array.from({ length: 5 }, () => ['resume', 'suspend']).flat());
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it('does not suspend under a cue that is still playing', async () => {
    vi.useFakeTimers();
    try {
      const { oscillators, suspend } = fakeContext(0);
      void playSoundCue('start', 45);
      void playSoundCue('stop', 45);
      oscillators[0].onended?.();
      await vi.advanceTimersByTimeAsync(PLAYED_OUT_MS);
      expect(suspend).not.toHaveBeenCalled();
      oscillators[1].onended?.();
      await vi.advanceTimersByTimeAsync(PLAYED_OUT_MS);
      expect(suspend).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it('resumes only after a suspend still in flight', async () => {
    vi.useFakeTimers();
    try {
      const { oscillators, suspend, resume } = fakeContext(0);
      let finishSuspend = () => {};
      suspend.mockImplementationOnce(() => new Promise<void>((done) => { finishSuspend = done; }));
      void playSoundCue('stop', 45);
      oscillators[0].onended?.();
      await vi.advanceTimersByTimeAsync(PLAYED_OUT_MS);
      void playSoundCue('success', 45);
      await vi.advanceTimersByTimeAsync(5);
      expect(resume).toHaveBeenCalledOnce();
      finishSuspend();
      await vi.advanceTimersByTimeAsync(0);
      expect(resume).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it('replaces a context that never plays or cannot resume', async () => {
    vi.useFakeTimers();
    try {
      const { oscillators, resume, close, created } = fakeContext(0);
      void playSoundCue('start', 45);
      await vi.advanceTimersByTimeAsync(cueDurationMs('start') + 1000);
      expect(close).toHaveBeenCalledOnce();
      resume.mockRejectedValueOnce(new Error('no output device'));
      void playSoundCue('start', 45);
      await vi.advanceTimersByTimeAsync(0);
      expect(close).toHaveBeenCalledTimes(2);
      void playSoundCue('start', 45);
      oscillators[2].onended?.();
      await vi.advanceTimersByTimeAsync(PLAYED_OUT_MS);
      expect(created()).toBe(3);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it('settles on a fallback when the audio clock never reports the end', async () => {
    vi.useFakeTimers();
    try {
      fakeContext(0);
      let settled = false;
      void playSoundCue('start', 45).then(() => { settled = true; });
      await vi.advanceTimersByTimeAsync(cueDurationMs('start') + 999);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(settled).toBe(true);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it('keeps the start cue well inside the backend mute cap', () => {
    // output_quieting.rs START_CUE_CAP (500 ms) mutes anyway if the play-out
    // report never arrives. The cue, the 200 ms latency bound, and the margin
    // must fit with room for a slow webview; a longer cue fails here.
    const START_CUE_CAP_MS = 500;
    expect(cueDurationMs('start')).toBe(70);
    expect(cueDurationMs('start') + 200 + CUE_PLAYOUT_MARGIN_MS).toBeLessThan(START_CUE_CAP_MS);
  });
});
