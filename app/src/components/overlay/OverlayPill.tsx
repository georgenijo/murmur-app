import type { OverlayGeometry } from '../../lib/overlayGeometry';
import { LiveWordsWheel } from './LiveWordsWheel';
import { PILL_WAVE_BARS_FULL, PILL_WAVE_BARS_MINI, pillWordsMaxText, waveWidth } from '../../lib/overlayPillFit';
import { OVERLAY_FIT_EASE, OVERLAY_FIT_MS, OVERLAY_WAVE_FOLD_MS } from '../../lib/overlayMotion';
import type { DictationStatus } from '../../lib/types';
import { NOTCH_BAR_COUNT, PILL_BAR_COUNT } from '../../lib/hooks/useWaveform';
import type { OverlayDeliveryCue } from '../../lib/hooks/useOverlayRuntime';
import type { OverlayFinish } from '../../lib/hooks/useOverlayFinish';
import { CLEANUP_REFUSED_LABEL, type OverlayIndicator, type OverlayVisual } from './deriveVisual';
import { PILL_BORDER } from './OverlayIsland';
import { bezelCue, type BezelGlyph } from './bezelCue';
import { modelUnavailableLabel } from '../../lib/modelUnavailable';

interface OverlayPillProps {
  geometry: OverlayGeometry;
  visual: OverlayVisual;
  status: DictationStatus;
  barRefs: React.MutableRefObject<(HTMLDivElement | null)[]>;
  smartAutoSummary?: OverlaySmartAutoSummary | null;
  deliveryCue?: OverlayDeliveryCue | null;
  /** The finish just landed (both placements show a check for a paste). */
  finish?: OverlayFinish | null;
  /** The floating pill's live words while recording, shown on a word
   * wheel. `null` when Live Words is off (the pill is then just the dot and
   * the waveform). */
  liveWords?: string | null;
  /** The live words came from a decode window that has slid past the start
   * of the recording (see `stitchWheelTokens`). */
  liveWordsClipped?: boolean;
  /** The capsule's drawn width when it hugs the words (see overlayPillFit);
   * undefined keeps the size's own width. */
  fitW?: number;
  /** The words' front line width, for the parent to fit the pill. */
  onFrontWidth?: (width: number | null) => void;
  /** The wheel's finished lines, for the hover card's unrolled transcript. */
  onFinishedLines?: (lines: string[]) => void;
  onRetryDelivery?: () => void;
  onPauseDeliveryTimer?: () => void;
  onResumeDeliveryTimer?: () => void;
}

export type OverlaySmartAutoSummary =
  | { kind: 'ready'; deviceName: string; reason: string }
  | { kind: 'probing'; deviceName: string; phase: string }
  | { kind: 'blocked'; retryAfterMs: number | null };

type IndicatorProps = Pick<OverlayPillProps, 'visual' | 'smartAutoSummary' | 'deliveryCue' | 'finish'>;
type RetryProps = Pick<OverlayPillProps, 'deliveryCue' | 'onRetryDelivery' | 'onPauseDeliveryTimer' | 'onResumeDeliveryTimer'>;

/**
 * Top-bar content, purely presentational and driven by `deriveVisual`.
 *
 * Notch: the status indicator sits in the left wing and the waveform in the
 * right wing; the flex spacer is the notch-obscured centre. Floating pill
 * (Bezel): one centred row pairs a monochrome shape with a word, or the red
 * dot with the waveform while recording. Delivery cues keep their inline
 * retry in both layouts. The parent owns the island container, native sizing,
 * and hover.
 */
export function OverlayPill({
  geometry,
  visual,
  status,
  barRefs,
  smartAutoSummary = null,
  deliveryCue = null,
  finish = null,
  liveWords = null,
  liveWordsClipped = false,
  fitW,
  onFrontWidth,
  onFinishedLines,
  onRetryDelivery,
  onPauseDeliveryTimer,
  onResumeDeliveryTimer,
}: OverlayPillProps) {
  const topH = geometry.collapsedH;
  const wingW = geometry.wingW;
  const delivery = visual.indicator.kind === 'clipboardOnly';
  const retryProps = { deliveryCue, onRetryDelivery, onPauseDeliveryTimer, onResumeDeliveryTimer };

  if (geometry.floating) {
    const cue = bezelCue(visual.indicator, deliveryCue, finish);
    const a11y = indicatorA11y(visual.indicator, deliveryCue);
    return (
      // The capsule's hairline border takes layout space; centre the row inside it.
      // The row is as wide as the capsule, not the (possibly larger) native
      // window, so a width change reveals it from the centre and never reflows.
      // A capsule fitting its words moves its row on the same curve.
      <div className="overlay-pill-row bezel-row" data-fit={fitW === undefined ? undefined : ''} style={{
        height: topH - 2 * PILL_BORDER,
        width: (fitW ?? geometry.island.pillW) - 2 * PILL_BORDER,
        alignSelf: 'center',
        transition: fitW === undefined ? undefined : `width ${OVERLAY_FIT_MS}ms ${OVERLAY_FIT_EASE}`,
      }}>
        <span className="bezel-glyph" {...a11y}><Glyph glyph={cue.glyph} /></span>
        {visual.indicator.kind === 'recording' ? (
          <>
            {/* Alongside words the waveform folds to four bars. */}
            <Waveform barRefs={barRefs} count={PILL_BAR_COUNT} status={status} visible={visual.waveformVisible} height={16}
              shown={liveWords?.trim() ? PILL_WAVE_BARS_MINI : PILL_WAVE_BARS_FULL} />
            {liveWords !== null && <LiveWordsWheel text={liveWords} clipped={liveWordsClipped} onFrontWidth={onFrontWidth}
              onFinishedLines={onFinishedLines} maxWidth={pillWordsMaxText(geometry.island.pillW)} hint={fitW === undefined} />}
          </>
        ) : cue.retry ? (
          <RetryButton {...retryProps} label={cue.word} />
        ) : cue.word ? (
          <>
            <span aria-hidden={a11y['aria-label'] ? true : undefined}>{cue.word}</span>
            {cue.action && <span className="bezel-chip" aria-hidden="true">{cue.action}</span>}
          </>
        ) : null}
      </div>
    );
  }

  const indicator = <StatusIndicator visual={visual} smartAutoSummary={smartAutoSummary} deliveryCue={deliveryCue} finish={finish} />;

  return (
    // The native overlay is anchor-owned; this surface deliberately is not a
    // drag region because arbitrary movement is neither persisted nor part of
    // the placement contract.
    <div className="flex items-center" style={{ height: topH }}>
      <div className="shrink-0 flex items-center justify-center" style={{ width: wingW }}>
        {indicator}
      </div>
      {/* Notch-obscured center — flex absorbs the physical notch width. */}
      <div className="flex-1" aria-hidden="true" />
      <div className="shrink-0 flex items-center justify-center" style={{ width: wingW }}>
        {delivery ? <DeliveryRetry {...retryProps} /> : (
          <Waveform barRefs={barRefs} count={NOTCH_BAR_COUNT} status={status} visible={visual.waveformVisible} height={14} />
        )}
      </div>
    </div>
  );
}

/** `shown` clips the strip to its first bars (the pill's four-bar waveform
 * alongside words); every bar stays mounted for the level meter. */
function Waveform({ barRefs, count, status, visible, height, shown }: {
  barRefs: OverlayPillProps['barRefs'];
  count: number;
  status: DictationStatus;
  visible: boolean;
  height: number;
  shown?: number;
}) {
  return (
    <div
      className="overlay-waveform flex items-center gap-[1.5px]"
      data-recording={status === 'recording' || undefined}
      data-bars={shown}
      style={{
        height, opacity: visible ? 1 : 0,
        ...(shown === undefined ? {} : {
          width: waveWidth(shown), flexShrink: 0, overflow: 'hidden',
          transition: `width ${OVERLAY_WAVE_FOLD_MS}ms ${OVERLAY_FIT_EASE}`,
        }),
      }}
      aria-hidden="true"
    >
      {Array.from({ length: count }, (_, i) => (
        <div
          key={i}
          ref={(el) => { barRefs.current[i] = el; }}
          className="overlay-waveform-bar w-[2px] rounded-full bg-white/90"
          style={{ height, flexShrink: 0 }}
        />
      ))}
    </div>
  );
}

/** How loud a notch glyph is. Only the recording dot is red (it carries its
 * own colour); `attention` is the one other hue, for anything the person
 * should act on or wait out; `idle` nearly disappears. */
export type NotchTone = 'ink' | 'attention' | 'idle';

export function notchTone(
  indicator: OverlayIndicator,
  deliveryCue: OverlayDeliveryCue | null,
  smartAutoSummary: OverlaySmartAutoSummary | null,
): NotchTone {
  switch (indicator.kind) {
    case 'idle': return smartAutoSummary?.kind === 'blocked' ? 'attention' : 'idle';
    case 'starting': return indicator.slow ? 'attention' : 'ink';
    case 'recovering':
    case 'hotkeyMiss':
    case 'microphoneFailure':
    case 'modelUnavailable':
    case 'startRefused':
      return 'attention';
    case 'clipboardOnly':
      return bezelCue(indicator, deliveryCue).glyph === 'warn' ? 'attention' : 'ink';
    default: return 'ink';
  }
}

/** The notch's left wing: the same single shape the floating pill shows, with
 * no word (the 28pt wing has room for the shape alone; hovering opens the
 * status line, and screen readers get the full sentence). */
function StatusIndicator({ visual, smartAutoSummary = null, deliveryCue = null, finish = null }: IndicatorProps) {
  const { indicator } = visual;
  // A paste that landed plays the same check as the floating pill; the notch's
  // other finishes stay quiet, as before.
  const landed = indicator.kind === 'idle' && finish === 'done';
  const cue = landed ? bezelCue(indicator, null, finish) : bezelCue(indicator, deliveryCue);
  const a11y = landed ? { role: 'img' as const, 'aria-label': 'Pasted' }
    : indicator.kind === 'idle' ? smartAutoA11y(smartAutoSummary) : indicatorA11y(indicator, deliveryCue);
  return (
    <span className="notch-glyph" data-tone={landed ? 'ink' : notchTone(indicator, deliveryCue, smartAutoSummary)} data-glyph={cue.glyph}
      data-probing={(!landed && smartAutoSummary?.kind === 'probing') || undefined}
      title={indicator.kind === 'idle' && !landed ? smartAutoTitle(smartAutoSummary) : undefined}
      style={indicator.kind === 'idle' && indicator.dimmed && !landed ? { opacity: 0.15 } : undefined}
      {...a11y}>
      <Glyph glyph={cue.glyph} />
    </span>
  );
}

function smartAutoA11y(summary: OverlaySmartAutoSummary | null): ReturnType<typeof indicatorA11y> {
  if (!summary) return {};
  const label = summary.kind === 'ready'
    ? `Smart Auto next capture ready with ${summary.deviceName}. ${summary.reason}.`
    : summary.kind === 'probing'
      ? `Smart Auto background check for ${summary.deviceName}: ${summary.phase}. Audio is not transcribed or saved.`
      : summary.retryAfterMs === null
        ? 'Smart Auto next capture blocked. Open settings to retry, verify signal, or pin an input.'
        : `Smart Auto next capture blocked. Cooldown: about ${Math.max(1, Math.ceil(summary.retryAfterMs / 1000))} seconds remaining.`;
  return { role: 'status', 'aria-live': 'polite', 'aria-label': label };
}

function smartAutoTitle(summary: OverlaySmartAutoSummary | null): string | undefined {
  if (!summary) return undefined;
  if (summary.kind === 'ready') return `Smart Auto: ${summary.deviceName}. ${summary.reason}.`;
  if (summary.kind === 'probing') return `Smart Auto checking ${summary.deviceName}: ${summary.phase}`;
  return summary.retryAfterMs === null
    ? 'Smart Auto blocked. Open settings to retry, verify signal, or pin an input.'
    : 'Smart Auto blocked. Waiting for cooldown.';
}

/** The notch's right wing during a delivery result: a retry icon when one can
 * still paste, otherwise nothing; the left glyph already says what happened. */
function DeliveryRetry({ deliveryCue = null, onRetryDelivery, onPauseDeliveryTimer, onResumeDeliveryTimer }: RetryProps) {
  if (!bezelCue({ kind: 'clipboardOnly' }, deliveryCue).retry) return null;
  return (
    <button
      type="button"
      tabIndex={-1}
      title={deliveryCue?.message}
      aria-label="Try delivery again"
      className="notch-retry"
      onPointerDown={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onPauseDeliveryTimer?.();
      }}
      onPointerLeave={onResumeDeliveryTimer}
      onPointerCancel={onResumeDeliveryTimer}
      onMouseDown={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      onDoubleClick={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation();
        onRetryDelivery?.();
      }}
    >
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M21 12a9 9 0 1 1-3-6.7L21 8" />
        <path d="M21 3v5h-5" />
      </svg>
    </button>
  );
}

/** The notch indicator's accessible names, carried by the Bezel glyph. */
function indicatorA11y(indicator: OverlayIndicator, deliveryCue: OverlayDeliveryCue | null): {
  role?: 'img' | 'status'; 'aria-live'?: 'polite' | 'assertive'; 'aria-label'?: string;
} {
  switch (indicator.kind) {
    case 'calibrating': return { role: 'img', 'aria-label': 'calibrating overlay' };
    case 'cancelled': return { role: 'img', 'aria-label': 'Cancelled' };
    case 'processing': return { role: 'img', 'aria-label': 'Transcribing' };
    case 'hotkeyMiss': return { role: 'img', 'aria-label': 'Tap missed' };
    case 'starting': return { role: 'img', 'aria-label': indicator.slow ? 'still connecting microphone' : 'connecting microphone' };
    case 'recording': return { role: 'img', 'aria-label': 'Recording' };
    case 'meeting': return { role: 'img', 'aria-label': indicator.processing ? 'finishing meeting transcript' : 'meeting capture active' };
    case 'recovering': return { role: 'img', 'aria-label': 'recovering microphone' };
    case 'startRefused': return { role: 'status', 'aria-live': 'polite', 'aria-label': CLEANUP_REFUSED_LABEL };
    case 'modelUnavailable':
      return { role: 'status', 'aria-live': 'assertive', 'aria-label': modelUnavailableLabel(indicator.reason) };
    case 'microphoneFailure':
      return {
        role: 'status',
        'aria-live': 'assertive',
        'aria-label': indicator.failure === 'chooseMicrophone'
          ? 'Selected microphone unavailable. Open settings to choose another.'
          : indicator.failure === 'openMicrophoneSettings'
            ? 'Microphone access denied. Open System Settings to grant access.'
            : indicator.failure === 'waitForPartialTranscription'
              ? 'Microphone capture was interrupted. Waiting for the partial transcription.'
              : 'Microphone capture failed. Try recording again.',
      };
    case 'clipboardOnly':
      return {
        role: 'status',
        'aria-live': 'polite',
        'aria-label': deliveryCue?.message ?? 'Text copied to clipboard. Paste manually or try again.',
      };
    default: return {};
  }
}

function Glyph({ glyph }: { glyph: BezelGlyph }) {
  if (glyph === 'dot') return <span className="bezel-dot" />;
  if (glyph === 'ring') return <span className="bezel-ring" />;
  if (glyph === 'spinner') return <span className="bezel-spinner" />;
  const stroke = { fill: 'none', stroke: 'currentColor', strokeLinecap: 'round', strokeLinejoin: 'round' } as const;
  return (
    <svg className={glyph === 'check' ? 'glyph-check' : undefined} width="12" height="12" viewBox="0 0 24 24" strokeWidth={glyph === 'mic' || glyph === 'micOff' || glyph === 'arrows' || glyph === 'clipboard' ? 2 : 2.6} {...stroke} aria-hidden="true">
      {glyph === 'check' ? <path className="glyph-check-path" pathLength={1} d="M5 12.5l4.5 4.5L19 7.5" />
        : glyph === 'cross' ? <path d="M6 6l12 12M18 6L6 18" />
          : glyph === 'warn' ? <><path d="M12 3.5L22 20.5H2z" /><path d="M12 10v4.5" /><path d="M12 17.6v.1" /></>
            : glyph === 'clipboard' ? <><rect x="8" y="2" width="8" height="4" rx="1" /><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" /></>
            : glyph === 'micOff' ? <><path d="M9 9V5a3 3 0 0 1 5.6-1.5" /><path d="M15 11.5V13a3 3 0 0 1-.4 1.5" /><path d="M5 10v2a7 7 0 0 0 11.2 5.6" /><path d="M19 10v2a7 7 0 0 1-.5 2.6" /><path d="M12 19v3" /><path d="M3 3l18 18" /></>
            : glyph === 'arrows' ? <path d="M12 3v18M8 7l4-4 4 4M8 17l4 4 4-4" />
              : <><rect x="9" y="1" width="6" height="12" rx="3" /><path d="M5 10a7 7 0 0 0 14 0" /><line x1="12" y1="17" x2="12" y2="21" /></>}
    </svg>
  );
}

/** The pill's delivery retry: a word-sized button inside the capsule. */
function RetryButton({ deliveryCue = null, onRetryDelivery, onPauseDeliveryTimer, onResumeDeliveryTimer, label }: RetryProps & { label: string }) {
  return (
    <button
      type="button"
      tabIndex={-1}
      title={deliveryCue?.message}
      aria-label="Try delivery again"
      className="bezel-retry whitespace-nowrap"
      onPointerDown={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onPauseDeliveryTimer?.();
      }}
      onPointerLeave={onResumeDeliveryTimer}
      onPointerCancel={onResumeDeliveryTimer}
      onMouseDown={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      onDoubleClick={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation();
        onRetryDelivery?.();
      }}
    >
      {label}
    </button>
  );
}
