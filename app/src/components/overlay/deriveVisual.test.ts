import { describe, expect, it } from 'vitest';
import { deriveVisual, type OverlayIndicator } from './deriveVisual';
import type { DictationStatus } from '../../lib/types';

describe('deriveVisual', () => {
  it.each([
    ['idle', false, false, false, { kind: 'idle', dimmed: false }, false, false],
    ['starting', false, false, false, { kind: 'starting', slow: false }, false, false],
    ['recording', false, false, false, { kind: 'recording' }, false, true],
    ['recording', false, true, false, { kind: 'hotkeyMiss' }, true, false],
    ['recording', true, false, false, { kind: 'cancelled' }, false, false],
    ['recovering', false, false, false, { kind: 'recovering' }, false, false],
    ['processing', false, false, false, { kind: 'processing' }, false, false],
  ] as [DictationStatus, boolean, boolean, boolean, OverlayIndicator, boolean, boolean][])(
    'status=%s cancelled=%s hotkeyMiss=%s disabled=%s',
    (status, showCancelled, showHotkeyMiss, disabled, indicator, showTapMissedLabel, waveformVisible) => {
      const visual = deriveVisual(status, showCancelled, showHotkeyMiss, disabled);
      expect(visual.indicator).toEqual(indicator);
      expect(visual.showTapMissedLabel).toBe(showTapMissedLabel);
      expect(visual.waveformVisible).toBe(waveformVisible);
    },
  );

  it('calibration takes visual priority and hides the recording waveform', () => {
    const visual = deriveVisual('recording', true, true, true, 'retry', true, true);
    expect(visual.indicator).toEqual({ kind: 'calibrating' });
    expect(visual.waveformVisible).toBe(false);
  });

  it('shows a distinct persistent meeting indicator and finishing state', () => {
    expect(
      deriveVisual('idle', false, false, false, false, false, false, 'recording').indicator,
    ).toEqual({ kind: 'meeting', processing: false });
    expect(
      deriveVisual('idle', false, false, false, false, false, false, 'processing').indicator,
    ).toEqual({ kind: 'meeting', processing: true });
  });

  it('keeps failure and refusal flashes above clipboard-only', () => {
    expect(
      deriveVisual('idle', true, false, false, false, false, false, 'idle', true).indicator,
    ).toEqual({ kind: 'cancelled' });
    expect(
      deriveVisual('idle', false, false, false, 'chooseMicrophone', false, false, 'idle', true).indicator,
    ).toEqual({ kind: 'microphoneFailure', failure: 'chooseMicrophone' });
    expect(
      deriveVisual('idle', false, true, false, false, false, false, 'idle', true).indicator,
    ).toEqual({ kind: 'hotkeyMiss' });
  });

  it('clipboard-only does not add waveform or hotkey-miss decoration', () => {
    const visual = deriveVisual('idle', false, false, false, false, false, false, 'idle', true);
    expect(visual.indicator).toEqual({ kind: 'clipboardOnly' });
    expect(visual.showTapMissedLabel).toBe(false);
    expect(visual.waveformVisible).toBe(false);
  });

  it('shows a model-unavailable cue above a hotkey miss but below cancel and mic failure', () => {
    const call = (cancelled: boolean, miss: boolean, mic: 'chooseMicrophone' | false) =>
      deriveVisual('idle', cancelled, miss, false, mic, false, false, 'idle', false, 'incomplete');
    expect(call(false, false, false).indicator).toEqual({ kind: 'modelUnavailable', reason: 'incomplete' });
    expect(call(false, true, false).indicator).toEqual({ kind: 'modelUnavailable', reason: 'incomplete' });
    expect(call(false, false, 'chooseMicrophone').indicator.kind).toBe('microphoneFailure');
    expect(call(true, false, false).indicator.kind).toBe('cancelled');
  });
});

describe('deriveVisual start refused', () => {
  it('shows the cleanup refusal on an idle overlay, below hotkey miss and above idle', () => {
    expect(deriveVisual('idle', false, false, false, false, false, false, 'idle', false, null, true).indicator)
      .toEqual({ kind: 'startRefused' });
    expect(deriveVisual('idle', false, true, false, false, false, false, 'idle', false, null, true).indicator)
      .toEqual({ kind: 'hotkeyMiss' });
    expect(deriveVisual('idle', false, false, false, false, false, false, 'idle', false, null, false).indicator)
      .toEqual({ kind: 'idle', dimmed: false });
  });
});
