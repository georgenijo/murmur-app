import { describe, expect, it } from 'vitest';
import { bezelCue } from './bezelCue';
import type { OverlayIndicator } from './deriveVisual';
import type { ModelUnavailableReason } from '../../lib/modelUnavailable';
import type { OverlayDeliveryCue } from '../../lib/hooks/useOverlayRuntime';
import type { DeliveryRetryResult } from '../../lib/deliveryRecovery';

describe('bezelCue', () => {
  it('pairs every visible state with one shape and one word', () => {
    const cases: [OverlayIndicator, string, string][] = [
      [{ kind: 'calibrating' }, 'arrows', 'Calibrating'],
      [{ kind: 'cancelled' }, 'cross', 'Cancelled'],
      [{ kind: 'microphoneFailure', failure: 'chooseMicrophone' }, 'micOff', 'No mic'],
      [{ kind: 'microphoneFailure', failure: 'openMicrophoneSettings' }, 'micOff', 'Mic denied'],
      [{ kind: 'microphoneFailure', failure: 'waitForPartialTranscription' }, 'warn', 'Mic lost'],
      [{ kind: 'microphoneFailure', failure: 'retry' }, 'warn', 'Mic failed'],
      [{ kind: 'hotkeyMiss' }, 'warn', 'Tap missed'],
      [{ kind: 'meeting', processing: false }, 'dot', 'Meeting'],
      [{ kind: 'meeting', processing: true }, 'spinner', 'Finishing'],
      [{ kind: 'starting', slow: true }, 'ring', 'Connecting'],
      [{ kind: 'recovering' }, 'spinner', 'Recovering'],
      [{ kind: 'processing' }, 'spinner', 'Transcribing…'],
    ];
    for (const [indicator, glyph, word] of cases) {
      expect(bezelCue(indicator)).toEqual({ glyph, word });
    }
    // Recording pairs the dot with the waveform instead of a word.
    expect(bezelCue({ kind: 'recording' })).toEqual({ glyph: 'dot', word: '' });
  });

  it('names a speech-model problem with a phrase and the action a click takes', () => {
    const cases: [ModelUnavailableReason, string, string][] = [
      ['notInstalled', 'No speech model', 'Fix'],
      ['incomplete', 'Model incomplete', 'Fix'],
      ['downloading', 'Model downloading', 'View'],
      ['unsupported', 'Model unsupported', 'Fix'],
      ['loadFailed', 'Model failed to load', 'Fix'],
    ];
    for (const [reason, word, action] of cases) {
      expect(bezelCue({ kind: 'modelUnavailable', reason })).toEqual({ glyph: 'warn', word, action });
    }
  });

  it('names every way a dictation ends, and checks only a posted paste', () => {
    const idle = { kind: 'idle', dimmed: false } as const;
    expect(bezelCue(idle, null, 'done')).toEqual({ glyph: 'check', word: 'Done' });
    // No speech, too short or a failed transcription: nothing was delivered.
    expect(bezelCue(idle, null, 'nothing')).toEqual({ glyph: 'cross', word: 'Nothing' });
    expect(bezelCue(idle, null, 'notPasted')).toEqual({ glyph: 'warn', word: 'Not pasted' });
    expect(bezelCue(idle, null, 'unconfirmed')).toEqual({ glyph: 'warn', word: 'Unconfirmed' });
    expect(bezelCue(idle, null, null)).toEqual({ glyph: 'mic', word: '' });
  });

  it('offers the delivery retry as the word only while a retry can paste', () => {
    const delivery = (cue: OverlayDeliveryCue) => bezelCue({ kind: 'clipboardOnly' }, cue);
    const result = (kind: DeliveryRetryResult['kind'], retryable?: boolean) =>
      delivery({ kind, message: 'Synthetic.', ...(retryable === undefined ? {} : { retryable }) });
    expect(result('auto_pasted')).toEqual({ glyph: 'check', word: 'Pasted' });
    expect(delivery({ kind: 'retrying', message: 'Synthetic.' })).toEqual({ glyph: 'spinner', word: 'Trying…' });
    expect(result('empty')).toEqual({ glyph: 'cross', word: 'Nothing' });
    expect(result('failed')).toEqual({ glyph: 'warn', word: 'Try again', retry: true });
    expect(result('busy')).toEqual({ glyph: 'warn', word: 'Try again', retry: true });
    // A refused retry says so instead of offering the same "Paste" again.
    expect(result('clipboard_only')).toEqual({ glyph: 'warn', word: 'Not pasted', retry: true });
    expect(result('clipboard_only', false)).toEqual({ glyph: 'warn', word: 'Not pasted' });
    expect(delivery({ kind: 'confirmed_clipboard', message: 'Synthetic.', retryable: true }))
      .toEqual({ glyph: 'clipboard', word: 'Paste', retry: true });
    // The target app was never identified: a retry could never paste.
    expect(delivery({ kind: 'confirmed_clipboard', message: 'Synthetic.', retryable: false }))
      .toEqual({ glyph: 'clipboard', word: 'Copied' });
  });
});
