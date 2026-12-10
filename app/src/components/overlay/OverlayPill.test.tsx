import geometryFixture from './overlay-geometry.fixture.json';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OverlayGeometry } from '../../lib/overlayGeometry';
import { NOTCH_BAR_COUNT, PILL_BAR_COUNT } from '../../lib/hooks/useWaveform';
import { OverlayPill, type OverlaySmartAutoSummary } from './OverlayPill';
import type { OverlayIndicator } from './deriveVisual';
import type { OverlayDeliveryCue } from '../../lib/hooks/useOverlayRuntime';
import {
  MODEL_WORD_MAX_CHARS,
  modelUnavailablePhrase,
  modelUnavailableWord,
  type ModelUnavailableReason,
} from '../../lib/modelUnavailable';

const barRefs = { current: [] as (HTMLDivElement | null)[] };

const geometry: OverlayGeometry = {
  windowW: 257,
  collapsedH: 32,
  expandedH: 96,
  pillIdleW: 221,
  pillActiveW: 257,
  pillMarginIdle: 0,
  pillMarginActive: 0,
  dropdownH: 64,
  wingW: 36,
  floating: false,
  island: geometryFixture.notched.island,
};

function CuePill({
  indicator,
  smartAutoSummary,
  deliveryCue,
  onRetryDelivery,
  onPauseDeliveryTimer,
  onResumeDeliveryTimer,
}: {
  indicator: OverlayIndicator;
  smartAutoSummary?: OverlaySmartAutoSummary;
  deliveryCue?: OverlayDeliveryCue;
  onRetryDelivery?: () => void;
  onPauseDeliveryTimer?: () => void;
  onResumeDeliveryTimer?: () => void;
}) {
  return (
    <OverlayPill
      geometry={geometry}
      visual={{
        indicator,
        showTapMissedLabel: false,
        waveformVisible: false,
      }}
      status="idle"
      barRefs={barRefs}
      smartAutoSummary={smartAutoSummary}
      deliveryCue={deliveryCue}
      onRetryDelivery={onRetryDelivery}
      onPauseDeliveryTimer={onPauseDeliveryTimer}
      onResumeDeliveryTimer={onResumeDeliveryTimer}
    />
  );
}

describe('OverlayPill transient cues', () => {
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
    vi.restoreAllMocks();
  });

  it.each<OverlayIndicator>([
    { kind: 'microphoneFailure', failure: 'chooseMicrophone' }, { kind: 'clipboardOnly' },
  ])('the priority cue $kind hides the waveform', async (indicator) => {
    await act(async () => root.render(<OverlayPill geometry={geometryFixture.processingNotched} barRefs={barRefs}
      visual={{ indicator, showTapMissedLabel: false, waveformVisible: false }} status="idle" />));
    const waveform = container.querySelector<HTMLElement>('.overlay-waveform');
    if (waveform) expect(waveform.style.opacity).toBe('0');
    else expect(indicator.kind).toBe('clipboardOnly');
    expect(container.querySelector('[aria-label="Done"]')).toBeNull();
  });

  it('does not advertise free native dragging on the anchor-owned top bar', async () => {
    await act(async () => root.render(<CuePill indicator={{ kind: 'idle', dimmed: false }} />));

    expect(container.querySelector('[data-tauri-drag-region]')).toBeNull();
  });

  it('renders an accessible manual-paste status with a non-focusing retry action', async () => {
    const onRetryDelivery = vi.fn();
    const onPauseDeliveryTimer = vi.fn();
    const onResumeDeliveryTimer = vi.fn();
    await act(async () => root.render(
      <CuePill
        indicator={{ kind: 'clipboardOnly' }}
        deliveryCue={{ kind: 'confirmed_clipboard', message: 'Text copied. Try again.', retryable: true }}
        onRetryDelivery={onRetryDelivery}
        onPauseDeliveryTimer={onPauseDeliveryTimer}
        onResumeDeliveryTimer={onResumeDeliveryTimer}
      />,
    ));

    const status = container.querySelector<HTMLElement>('[role="status"]');
    // The notch wing shows one shape and no words; the sentence is the label.
    expect(status?.textContent).toBe('');
    expect(status?.dataset.glyph).toBe('clipboard');
    expect(status?.getAttribute('aria-live')).toBe('polite');
    expect(status?.getAttribute('aria-label')).toBe('Text copied. Try again.');
    const action = container.querySelector<HTMLButtonElement>('[aria-label="Try delivery again"]')!;
    // The 28pt notch wing fits only the retry icon; the label stays accessible.
    expect(action.textContent).toBe('');
    expect(action.querySelector('svg')).not.toBeNull();
    expect(action.tabIndex).toBe(-1);
    expect(action.className).toBe('notch-retry');
    const pointerDown = new MouseEvent('pointerdown', { bubbles: true, cancelable: true });
    action.dispatchEvent(pointerDown);
    expect(pointerDown.defaultPrevented).toBe(true);
    expect(onPauseDeliveryTimer).toHaveBeenCalledOnce();
    const mouseDown = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    action.dispatchEvent(mouseDown);
    expect(mouseDown.defaultPrevented).toBe(true);
    await act(async () => action.click());
    expect(onRetryDelivery).toHaveBeenCalledOnce();

    action.dispatchEvent(new MouseEvent('pointerout', { bubbles: true }));
    expect(onResumeDeliveryTimer).toHaveBeenCalledOnce();
  });

  it.each([
    [{ kind: 'auto_pasted', message: 'Pasted.' } as const, 'check', 'ink', false],
    [{ kind: 'retrying', message: 'Trying.' } as const, 'spinner', 'ink', false],
    [{ kind: 'clipboard_only', message: 'Clipboard changed.' } as const, 'warn', 'attention', true],
    [{ kind: 'empty', message: 'Nothing.' } as const, 'cross', 'ink', false],
    [{ kind: 'busy', message: 'Busy.' } as const, 'warn', 'attention', true],
    [{ kind: 'failed', message: 'Failed.' } as const, 'warn', 'attention', true],
  ])('renders a %s delivery result in the notch as one shape and no words', async (deliveryCue, glyph, tone, retryable) => {
    await act(async () => root.render(
      <CuePill indicator={{ kind: 'clipboardOnly' }} deliveryCue={deliveryCue} />,
    ));
    const status = container.querySelector<HTMLElement>('[role="status"]')!;
    expect(status.dataset.glyph).toBe(glyph);
    expect(status.dataset.tone).toBe(tone);
    expect(status.getAttribute('aria-label')).toBe(deliveryCue.message);
    expect(container.textContent).toBe('');
    expect(Boolean(container.querySelector('[aria-label="Try delivery again"]'))).toBe(retryable);
  });

  it('plays the landed check in the notch for a paste and only for a paste', async () => {
    const idle = { indicator: { kind: 'idle', dimmed: true } as const, showTapMissedLabel: false, waveformVisible: false };
    await act(async () => root.render(<OverlayPill geometry={geometry} visual={idle} status="idle" barRefs={barRefs} finish="done" />));
    const glyph = container.querySelector<HTMLElement>('.notch-glyph')!;
    expect(glyph.dataset.glyph).toBe('check');
    expect(glyph.dataset.tone).toBe('ink');
    expect(glyph.style.opacity).toBe('');
    expect(glyph.getAttribute('aria-label')).toBe('Pasted');
    expect(glyph.querySelector('.glyph-check .glyph-check-path')).not.toBeNull();
    expect(container.textContent).toBe('');
    for (const finish of ['nothing', 'notPasted', 'unconfirmed', null] as const) {
      await act(async () => root.render(<OverlayPill geometry={geometry} visual={idle} status="idle" barRefs={barRefs} finish={finish} />));
      expect(container.querySelector<HTMLElement>('.notch-glyph')!.dataset.glyph).toBe('mic');
    }
  });

  it('pairs a monochrome shape with a word in the floating pill', async () => {
    await act(async () => root.render(<OverlayPill geometry={geometryFixture.pillProcessing} barRefs={barRefs}
      visual={{ indicator: { kind: 'processing' }, showTapMissedLabel: false, waveformVisible: false }} status="processing" />));
    const row = container.querySelector<HTMLElement>('.overlay-pill-row.bezel-row')!;
    expect(row.querySelector('.bezel-spinner')).not.toBeNull();
    expect(row.textContent).toBe('Transcribing…');
    expect(row.querySelector('.overlay-waveform')).toBeNull();
    await act(async () => root.render(<OverlayPill geometry={geometryFixture.pillProcessing} barRefs={barRefs} finish="done"
      visual={{ indicator: { kind: 'idle', dimmed: false }, showTapMissedLabel: false, waveformVisible: false }} status="idle" />));
    expect(container.querySelector('.overlay-pill-row')?.textContent).toBe('Done');
    await act(async () => root.render(<OverlayPill geometry={geometryFixture.pillProcessing} barRefs={barRefs} finish="nothing"
      visual={{ indicator: { kind: 'idle', dimmed: false }, showTapMissedLabel: false, waveformVisible: false }} status="idle" />));
    expect(container.querySelector('.overlay-pill-row')?.textContent).toBe('Nothing');
  });

  it('pairs the red dot with the waveform while the floating pill records', async () => {
    await act(async () => root.render(<OverlayPill geometry={geometryFixture.pillRecording} barRefs={barRefs}
      visual={{ indicator: { kind: 'recording' }, showTapMissedLabel: false, waveformVisible: true }} status="recording" />));
    expect(container.querySelector('[role="img"][aria-label="Recording"] .bezel-dot')).not.toBeNull();
    expect(container.querySelectorAll('.overlay-waveform-bar')).toHaveLength(PILL_BAR_COUNT);
    expect(container.querySelector('.overlay-pill-row')?.textContent).toBe('');
  });

  it('offers a copied result as a paste retry in the floating pill', async () => {
    await act(async () => root.render(<OverlayPill geometry={geometryFixture.pillProcessing} barRefs={barRefs}
      visual={{ indicator: { kind: 'clipboardOnly' }, showTapMissedLabel: false, waveformVisible: false }} status="idle"
      deliveryCue={{ kind: 'confirmed_clipboard', message: 'Copied.', retryable: true }} />));
    expect(container.querySelector('[role="status"]')?.getAttribute('aria-label')).toBe('Copied.');
    expect(container.querySelector('[aria-label="Try delivery again"]')?.textContent).toBe('Paste');
  });

  it('says a refused retry was not pasted instead of showing Paste again', async () => {
    await act(async () => root.render(<OverlayPill geometry={geometryFixture.pillProcessing} barRefs={barRefs}
      visual={{ indicator: { kind: 'clipboardOnly' }, showTapMissedLabel: false, waveformVisible: false }} status="idle"
      deliveryCue={{ kind: 'clipboard_only', message: 'The original app is no longer focused.' }} />));
    expect(container.querySelector('[role="status"]')?.getAttribute('aria-label'))
      .toBe('The original app is no longer focused.');
    expect(container.querySelector('[aria-label="Try delivery again"]')?.textContent).toBe('Not pasted');
  });

  it.each([
    ['floating', geometryFixture.pillProcessing, 'Copied'],
    ['notch', geometry, ''],
  ] as const)('offers no retry in the %s overlay when the target app was never identified', async (_name, shape, word) => {
    const onRetryDelivery = vi.fn();
    await act(async () => root.render(<OverlayPill geometry={shape} barRefs={barRefs} onRetryDelivery={onRetryDelivery}
      visual={{ indicator: { kind: 'clipboardOnly' }, showTapMissedLabel: false, waveformVisible: false }} status="idle"
      deliveryCue={{ kind: 'confirmed_clipboard', message: 'Press Cmd+V.', retryable: false }} />));
    expect(container.querySelector('[aria-label="Try delivery again"]')).toBeNull();
    expect(container.textContent).toBe(word);
    expect(container.querySelector('[role="status"]')?.getAttribute('aria-label')).toBe('Press Cmd+V.');
  });

  it('spells out the retry inside the wider floating pill', async () => {
    await act(async () => root.render(<OverlayPill geometry={geometryFixture.pillProcessing} barRefs={barRefs}
      visual={{ indicator: { kind: 'clipboardOnly' }, showTapMissedLabel: false, waveformVisible: false }} status="idle"
      deliveryCue={{ kind: 'failed', message: 'Failed.' }} />));
    expect(container.querySelector('[aria-label="Try delivery again"]')?.textContent).toBe('Try again');
  });

  it('renders an actionable, non-interactive mic-off status for an unavailable device', async () => {
    await act(async () => root.render(
      <CuePill indicator={{ kind: 'microphoneFailure', failure: 'chooseMicrophone' }} />,
    ));

    const status = container.querySelector<HTMLElement>('[role="status"]');
    expect(status?.getAttribute('aria-live')).toBe('assertive');
    expect(status?.getAttribute('aria-label')).toBe(
      'Selected microphone unavailable. Open settings to choose another.',
    );
    expect(status?.querySelector('svg')).not.toBeNull();
    expect(status?.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    expect(container.querySelector('button')).toBeNull();
  });

  it('keeps other microphone failures generic and truthful', async () => {
    await act(async () => root.render(
      <CuePill indicator={{ kind: 'microphoneFailure', failure: 'retry' }} />,
    ));

    const status = container.querySelector<HTMLElement>('[role="status"]');
    expect(status?.dataset.glyph).toBe('warn');
    expect(status?.dataset.tone).toBe('attention');
    expect(status?.getAttribute('aria-label')).toBe(
      'Microphone capture failed. Try recording again.',
    );
  });

  it('renders the exact permission and partial-transcription actions', async () => {
    await act(async () => root.render(
      <CuePill indicator={{ kind: 'microphoneFailure', failure: 'openMicrophoneSettings' }} />,
    ));
    expect(container.querySelector<HTMLElement>('[role="status"]')?.getAttribute('aria-label'))
      .toBe('Microphone access denied. Open System Settings to grant access.');

    await act(async () => root.render(
      <CuePill indicator={{
        kind: 'microphoneFailure',
        failure: 'waitForPartialTranscription',
      }} />,
    ));
    expect(container.querySelector<HTMLElement>('[role="status"]')?.getAttribute('aria-label'))
      .toBe('Microphone capture was interrupted. Waiting for the partial transcription.');
  });

  it('identifies a verified Smart Auto route without exposing its device ID', async () => {
    await act(async () => root.render(
      <CuePill
        indicator={{ kind: 'idle', dimmed: false }}
        smartAutoSummary={{ kind: 'ready', deviceName: 'USB Microphone', reason: 'preferred included microphone' }}
      />,
    ));

    const status = container.querySelector<HTMLElement>('[role="status"]');
    expect(status?.getAttribute('aria-label')).toBe('Smart Auto next capture ready with USB Microphone. preferred included microphone.');
    expect(status?.getAttribute('title')).toBe('Smart Auto: USB Microphone. preferred included microphone.');
    expect(status?.getAttribute('aria-live')).toBe('polite');
    expect(status?.textContent).not.toContain('usb-device-id');
  });

  it('shows when Smart Auto needs verification while leaving higher-priority cues alone', async () => {
    await act(async () => root.render(
      <CuePill indicator={{ kind: 'idle', dimmed: false }} smartAutoSummary={{ kind: 'blocked', retryAfterMs: null }} />,
    ));
    expect(container.querySelector<HTMLElement>('[role="status"]')?.getAttribute('aria-label'))
      .toBe('Smart Auto next capture blocked. Open settings to retry, verify signal, or pin an input.');

    await act(async () => root.render(
      <CuePill indicator={{ kind: 'clipboardOnly' }} smartAutoSummary={{ kind: 'blocked', retryAfterMs: null }} />,
    ));
    expect(container.querySelector<HTMLElement>('[role="status"]')?.getAttribute('aria-label'))
      .toBe('Text copied to clipboard. Paste manually or try again.');
  });

  it('describes a background probe without presenting it as a manual preview', async () => {
    await act(async () => root.render(
      <CuePill
        indicator={{ kind: 'idle', dimmed: false }}
        smartAutoSummary={{ kind: 'probing', deviceName: 'USB Microphone', phase: 'checking signal' }}
      />,
    ));
    expect(container.querySelector<HTMLElement>('[role="status"]')?.getAttribute('aria-label'))
      .toBe('Smart Auto background check for USB Microphone: checking signal. Audio is not transcribed or saved.');
    expect(container.textContent).not.toContain('preview');
  });

  it('describes a cooldown without promising that background probing is enabled', async () => {
    await act(async () => root.render(
      <CuePill indicator={{ kind: 'idle', dimmed: false }} smartAutoSummary={{ kind: 'blocked', retryAfterMs: 60_000 }} />,
    ));
    const status = container.querySelector<HTMLElement>('[role="status"]');
    expect(status?.getAttribute('aria-label')).toBe('Smart Auto next capture blocked. Cooldown: about 60 seconds remaining.');
    expect(status?.getAttribute('title')).toBe('Smart Auto blocked. Waiting for cooldown.');
    expect(status?.getAttribute('aria-label')).not.toContain('scheduled');
  });

  it.each([
    ['notch', geometry, NOTCH_BAR_COUNT],
    ['floating pill', geometryFixture.pillRecording, PILL_BAR_COUNT],
  ] as const)('renders the %s waveform without transcript text or actions while recording', async (_name, g, count) => {
    await act(async () => root.render(<OverlayPill
      geometry={g}
      barRefs={barRefs}
      visual={{ indicator: { kind: 'recording' }, showTapMissedLabel: false, waveformVisible: true }}
      status="recording"
    />));
    // Provisional words stay in the optional click-through preview, never here.
    expect(container.querySelector('[aria-label^="Live transcription preview:"]')).toBeNull();
    expect(container.querySelectorAll('.overlay-waveform-bar')).toHaveLength(count);
    expect(container.querySelector<HTMLElement>('.overlay-waveform')?.style.opacity).toBe('1');
    expect(container.querySelector('button')).toBeNull();
  });

  const reasons: ModelUnavailableReason[] = ['notInstalled', 'incomplete', 'downloading', 'unsupported', 'loadFailed'];

  it.each(reasons)('shows the %s model problem on the widened floating pill as a glyph, a phrase and its action', async (reason) => {
    const g = geometryFixture.pillWarning as OverlayGeometry;
    await act(async () => root.render(<OverlayPill
      geometry={g}
      barRefs={barRefs}
      visual={{ indicator: { kind: 'modelUnavailable', reason }, showTapMissedLabel: false, waveformVisible: false }}
      status="idle"
    />));
    const row = container.querySelector<HTMLElement>('.bezel-row')!;
    const glyph = row.querySelector<HTMLElement>('.bezel-glyph')!;
    const { phrase, action } = modelUnavailablePhrase(reason);
    // The row keeps the capsule's inner height and is as wide as the widened
    // capsule; it carries exactly glyph, phrase and the action chip.
    expect(row.style.height).toBe(`${g.collapsedH - 2}px`);
    expect(row.style.width).toBe(`${g.island.pillW - 2}px`);
    expect(row.children).toHaveLength(3);
    expect(row.children[1].textContent).toBe(phrase);
    expect(row.children[2].textContent).toBe(action);
    expect(row.children[2].getAttribute('aria-hidden')).toBe('true');
    expect(g.island.pillW).toBe(256);
    // The notch status line still has one short word.
    expect(modelUnavailableWord(reason).length).toBeLessThanOrEqual(MODEL_WORD_MAX_CHARS);
    expect(glyph.querySelector('svg path[d^="M12 3.5"]')).not.toBeNull();
    expect(glyph.getAttribute('role')).toBe('status');
    expect(glyph.getAttribute('aria-live')).toBe('assertive');
    expect(glyph.getAttribute('aria-label')).toMatch(/speech model/);
    expect(container.querySelector('.overlay-waveform')).toBeNull();
    expect(container.querySelector('button')).toBeNull();
  });

  const recordingPill = (liveWords: string | null, fitW?: number, onFrontWidth?: (w: number | null) => void,
    liveWordsClipped?: boolean) => (
    <OverlayPill
      geometry={geometryFixture.pillWords as OverlayGeometry}
      barRefs={barRefs}
      visual={{ indicator: { kind: 'recording' }, showTapMissedLabel: false, waveformVisible: true }}
      status="recording"
      liveWords={liveWords}
      liveWordsClipped={liveWordsClipped}
      fitW={fitW}
      onFrontWidth={onFrontWidth}
    />
  );

  it('puts the live words on a wheel inside the slim recording pill, after the dot and waveform', async () => {
    await act(async () => root.render(recordingPill('and then we can make it more minimal')));
    const row = container.querySelector<HTMLElement>('.bezel-row')!;
    expect(row.style.width).toBe(`${geometryFixture.pillWords.island.pillW - 2}px`);
    expect(row.style.height).toBe(`${geometryFixture.pillWords.collapsedH - 2}px`);
    expect(geometryFixture.pillWords.collapsedH).toBe(34);
    // No selection band or any other box behind the words.
    expect([...row.querySelector('.bezel-wheel')!.children]
      .every((child) => child.matches('[role="status"], .bezel-wheel-line'))).toBe(true);
    expect(row.querySelector('[class*="band"]')).toBeNull();
    expect([...row.children].map((child) => child.className.split(' ')[0]))
      .toEqual(['bezel-glyph', 'overlay-waveform', 'bezel-wheel']);
    // Words past the front line's edge are held back until they are stable
    // (WHEEL_COMMIT_MS), so a first long partial shows one line.
    const lines = [...row.querySelectorAll('.bezel-wheel-line')].map((line) => line.textContent);
    expect(lines).toEqual(['and then we can make it more']);
    // Every bar stays mounted for the meter; alongside words four are shown.
    expect(container.querySelectorAll('.overlay-waveform-bar')).toHaveLength(PILL_BAR_COUNT);
    expect(container.querySelector<HTMLElement>('.overlay-waveform')!.dataset.bars).toBe('4');
    expect(container.querySelector<HTMLElement>('.overlay-waveform')!.style.width).toBe('12.5px');
    // The dot is still: no pulsing ring.
    expect(container.querySelector('[class*="ring"], [class*="pulse"]')).toBeNull();
    // One object: no second words surface is mounted anywhere.
    expect(container.querySelector('.live-words-card, .live-words-window')).toBeNull();
    // Words are announced politely, once, and never act as a control.
    const status = container.querySelector('.bezel-wheel [role="status"]');
    expect(status?.getAttribute('aria-live')).toBe('polite');
    expect(status?.getAttribute('aria-label')).toBe('Words recognized so far');
    expect(status?.textContent).toBe('and then we can make it more minimal');
    expect([...row.querySelectorAll('.bezel-wheel-line')].every((line) => line.getAttribute('aria-hidden') === 'true')).toBe(true);
    expect(container.querySelector('button')).toBeNull();
  });

  it('narrows its row to the fitted width and reports the front line width', async () => {
    const widths: (number | null)[] = [];
    await act(async () => root.render(recordingPill('', 120, (w) => widths.push(w))));
    const row = container.querySelector<HTMLElement>('.bezel-row')!;
    expect(row.style.width).toBe('118px');
    // Before words: the full twelve-bar waveform, no hint, no wheel in the row.
    expect(container.querySelector<HTMLElement>('.overlay-waveform')!.dataset.bars).toBe('12');
    expect(container.querySelector('.bezel-wheel-hint')).toBeNull();
    expect(container.querySelector('.bezel-wheel')!.classList.contains('bezel-wheel-idle')).toBe(true);
    expect(widths[widths.length - 1]).toBeNull();
    await act(async () => root.render(recordingPill('make it', 140, (w) => widths.push(w))));
    expect(row.style.width).toBe('138px');
    expect(row.style.transition).toContain('width 420ms');
    // 7 code points at the 6px test fallback.
    expect(widths[widths.length - 1]).toBe(42);
  });

  it('shows only the dot and the waveform when Live Words is off', async () => {
    await act(async () => root.render(recordingPill(null)));
    expect(container.querySelector('.bezel-wheel')).toBeNull();
    expect(container.querySelectorAll('.bezel-row > *')).toHaveLength(2);
  });

  it('shows Listening before the first words', async () => {
    await act(async () => root.render(recordingPill('')));
    expect(container.querySelector('.bezel-wheel-hint')?.textContent).toBe('Listening…');
    expect(container.querySelector('.bezel-wheel [role="status"]')?.textContent).toBe('');
  });

  it('keeps a long dictation to a few lines in the DOM and announces only its tail', async () => {
    const long = 'synthetic words '.repeat(60);
    await act(async () => root.render(recordingPill(long)));
    expect(container.querySelectorAll('.bezel-wheel-line').length).toBeLessThanOrEqual(3);
    const announced = container.querySelector('.bezel-wheel [role="status"]')!.textContent!;
    expect(announced.length).toBeLessThanOrEqual(160);
    expect(announced).not.toMatch(/\s{2}/);
  });

  it('keeps the front line through a pause once the decode window has slid past the start', async () => {
    // Past 20s each partial is only the trailing window. When the speaker
    // pauses, the window drains: the partials lose their first words while no
    // new ones arrive. The wheel must not read that as a shorter transcript.
    vi.useFakeTimers();
    try {
      const said = Array.from({ length: 48 }, (_, i) => `w${i}`);
      const widths: (number | null)[] = [];
      const report = (w: number | null) => widths.push(w);
      for (let n = 1; n <= 40; n++) {
        await act(async () => root.render(recordingPill(said.slice(0, n).join(' '), 200, report)));
        await act(async () => { vi.advanceTimersByTime(800); });
      }
      // The window slides on as the speaker keeps going...
      for (let n = 41; n <= said.length; n++) {
        await act(async () => root.render(recordingPill(said.slice(n - 40, n).join(' '), 200, report, true)));
        await act(async () => { vi.advanceTimersByTime(800); });
      }
      const front = () => container.querySelector('.bezel-wheel-line:last-child')?.textContent ?? '';
      const before = front();
      expect(before).toMatch(/w47$/);
      // ...then drains while they pause.
      for (let drop = 1; drop <= 36; drop++) {
        await act(async () => root.render(recordingPill(said.slice(8 + drop).join(' '), 200, report, true)));
        await act(async () => { vi.advanceTimersByTime(800); });
        expect(front()).toBe(before);
        expect(widths[widths.length - 1]).not.toBeNull();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('mirrors the model problem in the notch left wing without a waveform', async () => {
    await act(async () => root.render(
      <CuePill indicator={{ kind: 'modelUnavailable', reason: 'notInstalled' }} />,
    ));
    const status = container.querySelector<HTMLElement>('[role="status"]');
    expect(status?.getAttribute('aria-live')).toBe('assertive');
    expect(status?.getAttribute('aria-label')).toContain('speech model is not ready');
    expect(status?.querySelector('svg path[d^="M12 3.5"]')).not.toBeNull();
    expect(container.querySelector<HTMLElement>('.overlay-waveform')?.style.opacity).toBe('0');
  });
});
