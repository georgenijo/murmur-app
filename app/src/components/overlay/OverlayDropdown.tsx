import { useEffect, useRef, useState } from 'react';
import type { OverlayGeometry } from '../../lib/overlayGeometry';
import type { DictationStatus } from '../../lib/types';
import { CLEANUP_REFUSED_LABEL } from './deriveVisual';
import {
  smartDestinationLabel,
  type SmartDestinationStatus,
} from '../../lib/smartDestination';

function formatElapsed(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function PowerIcon({ stroke }: { stroke: string }) {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke={stroke} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 2v10" />
      <path d="M18.4 6.6a9 9 0 1 1-12.8 0" />
    </svg>
  );
}

function ClipboardPasteIcon({ stroke }: { stroke: string }) {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke={stroke} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="8" y="2" width="8" height="4" rx="1" />
      <path d="M16 4h2a2 2 0 0 1 2 2v4" />
      <path d="M8 4H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h5" />
      <path d="M16 14v6" />
      <path d="M13 17h6" />
    </svg>
  );
}

function SlidersIcon({ stroke }: { stroke: string }) {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke={stroke} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M4 7h4" />
      <path d="M12 7h8" />
      <circle cx="10" cy="7" r="2" />
      <path d="M4 17h10" />
      <path d="M18 17h2" />
      <circle cx="16" cy="17" r="2" />
    </svg>
  );
}

interface OverlayDropdownProps {
  geometry: OverlayGeometry;
  expanded: boolean;
  status: DictationStatus;
  stillConnecting: boolean;
  showTapMissed: boolean;
  /** A start was just refused because the last recording is still cleaning up. */
  startRefused?: boolean;
  /** Short model-problem label for the status line; null when the model is fine. */
  modelLabel?: string | null;
  smartDestinationStatus?: SmartDestinationStatus | null;
  smartDestinationAppName?: string | null;
  disabled: boolean;
  autoPaste: boolean;
  fileOutputEnabled: boolean;
  onToggleDisabled: (e: React.MouseEvent) => void;
  onToggleAutoPaste: (e: React.MouseEvent) => void;
  onOpenSettings: (e: React.MouseEvent) => void;
}

/**
 * The dropdown row revealed on hover-expand: the three quick-settings buttons
 * (centered), plus a separate status row for content too wide for a wing.
 * Keeping status out of the control row prevents long recovery and connection
 * labels from covering clickable actions on narrow displays.
 */
export function OverlayDropdown({
  geometry,
  expanded,
  status,
  stillConnecting,
  showTapMissed,
  startRefused = false,
  modelLabel = null,
  smartDestinationStatus = null,
  smartDestinationAppName = null,
  disabled,
  autoPaste,
  fileOutputEnabled,
  onToggleDisabled,
  onToggleAutoPaste,
  onOpenSettings,
}: OverlayDropdownProps) {
  const [elapsed, setElapsed] = useState(0);
  const recordingStartRef = useRef<number | null>(null);

  // Anchor the recording-start timestamp to the status->'recording' transition,
  // independent of hover/expand. Recording commonly starts via hotkey while the
  // card is collapsed; the user may hover much later, so elapsed must be measured
  // from recording start — not from when the timer became visible.
  useEffect(() => {
    if (status === 'recording') {
      recordingStartRef.current = Date.now();
    } else {
      recordingStartRef.current = null;
      setElapsed(0);
    }
  }, [status]);

  // Only tick the interval while the row is actually visible-and-recording (no
  // ticks when collapsed), but always compute displayed elapsed from the anchor.
  const recordingVisible = expanded && status === 'recording';
  useEffect(() => {
    if (!recordingVisible) return;
    const tick = () => {
      const start = recordingStartRef.current;
      if (start != null) setElapsed(Math.floor((Date.now() - start) / 1000));
    };
    tick();
    const id = setInterval(tick, 250);
    return () => clearInterval(id);
  }, [recordingVisible]);
  const effectiveAutoPaste = autoPaste && !fileOutputEnabled;
  const autoPastePaused = autoPaste && fileOutputEnabled;
  const autoPasteName = autoPastePaused ? 'Paused auto-paste while saving files' : 'Auto-paste';
  const autoPasteLabel = autoPastePaused
    ? 'Auto-paste paused while saving files'
    : effectiveAutoPaste
      ? 'Disable auto-paste'
      : 'Enable auto-paste';
  const autoPasteColor = effectiveAutoPaste
    ? '#10b981'
    : autoPastePaused
      ? '#f59e0b'
      : 'rgba(255,255,255,0.85)';
  const autoPasteBackground = effectiveAutoPaste
    ? 'rgba(16,185,129,0.16)'
    : autoPastePaused
      ? 'rgba(245,158,11,0.14)'
      : 'rgba(255,255,255,0.06)';
  const destinationLabel = (status === 'recording' || status === 'processing')
    && smartDestinationStatus
    ? smartDestinationLabel(smartDestinationStatus, smartDestinationAppName)
    : null;
  const showStatus = status === 'recording' || (status === 'processing' && destinationLabel)
    || status === 'starting' || status === 'recovering' || showTapMissed || startRefused
    || (modelLabel !== null && !geometry.floating);
  const statusQuiet = status === 'recording' && !showTapMissed && !startRefused && modelLabel === null;
  const reveal = {
    height: geometry.dropdownH,
    opacity: expanded ? 1 : 0,
    pointerEvents: expanded ? 'auto' : 'none',
    transition: 'opacity 200ms ease',
    transitionDelay: expanded ? '100ms' : '0ms',
  } as const;
  const collapsed = expanded ? {} : { inert: '' };

  if (geometry.floating) {
    // Bezel: one segmented strip growing up out of the capsule, in the
    // capsule's monochrome ink, with a one-line status beneath it. State is
    // the label and the selected background, never a hue: only the recording
    // dot carries colour.
    return (
      <div className="overlay-dropdown bezel-strip justify-center" role="group" aria-label="Quick settings"
        aria-hidden={!expanded} {...collapsed} style={reveal}>
        <div className="bezel-segments" data-testid="overlay-controls-row">
          <button type="button" aria-label={disabled ? 'Power off — enable Murmur' : 'Power — disable Murmur'} onClick={onToggleDisabled}
            className="bezel-segment">
            <PowerIcon stroke="currentColor" />
            <span>{disabled ? 'Off' : 'Power'}</span>
          </button>
          <button type="button" role="switch" aria-checked={effectiveAutoPaste}
            aria-label={autoPasteName}
            title={autoPasteLabel} onClick={onToggleAutoPaste} className="bezel-segment"
            style={{ opacity: disabled ? 0.35 : 1 }}>
            <ClipboardPasteIcon stroke="currentColor" />
            <span>{autoPastePaused ? 'Paused' : 'Paste'}</span>
          </button>
          <button type="button" aria-label="Open settings" onClick={onOpenSettings} className="bezel-segment">
            <SlidersIcon stroke="currentColor" />
            <span>Settings</span>
          </button>
        </div>
        {showStatus && (
          <span role={statusQuiet ? undefined : 'status'} aria-live={statusQuiet ? undefined : 'polite'}
            className="bezel-status pointer-events-none">
            {showTapMissed ? 'Tap missed'
              : startRefused ? CLEANUP_REFUSED_LABEL
              : status === 'recording' ? (
                <>
                  <span className="tabular-nums">{formatElapsed(elapsed)}</span>
                  {destinationLabel && <><span aria-hidden="true"> · </span>{destinationLabel}</>}
                </>
              ) : status === 'processing' ? destinationLabel
                : status === 'starting' ? (stillConnecting ? 'Still connecting' : 'Connecting')
                  : 'Audio recovering'}
          </span>
        )}
      </div>
    );
  }

  return (
    <div
      className="overlay-dropdown flex flex-col items-center justify-center gap-1"
      role="group"
      aria-label="Quick settings"
      aria-hidden={!expanded}
      {...collapsed}
      style={{ ...reveal, padding: '4px 8px 6px' }}
    >
      <div className="flex w-full items-center justify-center gap-3" data-testid="overlay-controls-row">
      {/* Global disable */}
      <button
        type="button"
        aria-label={disabled ? 'Enable Murmur' : 'Disable Murmur'}
        onClick={onToggleDisabled}
        className="shrink-0 flex items-center justify-center cursor-pointer rounded-[9px] transition-colors"
        style={{ width: 26, height: 26, background: disabled ? 'rgba(239,68,68,0.12)' : 'rgba(255,255,255,0.06)' }}
      >
        <PowerIcon stroke={disabled ? '#ef4444' : 'rgba(255,255,255,0.85)'} />
      </button>

      {/* Auto-paste */}
      <button
        type="button"
        role="switch"
        aria-checked={effectiveAutoPaste}
        aria-label={autoPasteName}
        title={autoPasteLabel}
        onClick={onToggleAutoPaste}
        className="shrink-0 flex items-center justify-center cursor-pointer rounded-[9px] transition-colors"
        style={{ width: 26, height: 26, opacity: disabled ? 0.35 : 1, background: autoPasteBackground }}
      >
        <ClipboardPasteIcon stroke={autoPasteColor} />
      </button>

      {/* Open settings */}
      <button
        type="button"
        aria-label="Open settings"
        onClick={onOpenSettings}
        className="shrink-0 flex items-center justify-center cursor-pointer rounded-[9px] transition-colors"
        style={{ width: 26, height: 26, background: 'rgba(255,255,255,0.06)' }}
      >
        <SlidersIcon stroke="rgba(255,255,255,0.85)" />
      </button>
      </div>

      {showStatus && (
        <span
          role={statusQuiet ? undefined : 'status'}
          aria-live={statusQuiet ? undefined : 'polite'}
          className="max-w-full truncate text-center leading-none pointer-events-none"
        >
          {/* Priority mirrors deriveVisual's indicator: hotkey-miss beats recording. */}
          {modelLabel || showTapMissed || startRefused ? (
            <span className="text-amber-300 font-medium" style={{ fontSize: 11 }}>
              {modelLabel ?? (showTapMissed ? 'Tap missed' : CLEANUP_REFUSED_LABEL)}
            </span>
          ) : status === 'recording' ? (
            <span className="text-white/60" style={{ fontSize: 11 }}>
              {destinationLabel ? (
                <>
                  <span className="tabular-nums">{formatElapsed(elapsed)}</span>
                  <span aria-hidden="true"> · </span>
                  <span className="font-medium text-sky-200">{destinationLabel}</span>
                </>
              ) : (
                <span className="tabular-nums">{formatElapsed(elapsed)}</span>
              )}
            </span>
          ) : status === 'processing' ? (
            <span className="font-medium text-sky-200" style={{ fontSize: 11 }}>
              {destinationLabel}
            </span>
          ) : status === 'starting' ? (
            <span className={stillConnecting ? 'text-amber-300 font-medium' : 'text-sky-300 font-medium'} style={{ fontSize: 11 }}>
              {stillConnecting ? 'Still connecting' : 'Connecting'}
            </span>
          ) : (
            <span className="text-amber-300 font-medium" style={{ fontSize: 11 }}>
              Audio recovering
            </span>
          )}
        </span>
      )}
    </div>
  );
}
