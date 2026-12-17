import { DockMicrophone, type DockInputProps } from './DockMicrophone';
import { MurmurWave } from '../ui/MurmurWave';
import { useEffect, useRef, useState, type MutableRefObject, type ReactNode } from 'react';
import { openMicrophoneSettings, type MicPermissionStatus } from '../../lib/dictation';
import { DashboardAction } from '../ui/DashboardPrimitives';
import { FileUp, Mic, Square } from 'lucide-react';
import {
  dictationKeyLabel,
  recordingShortcutHint,
  type DictationKey,
  type RecordingMode,
} from '../../lib/settings';
import type { MeetingRuntimePhase } from '../../lib/meetings';
import type { DictationStatus } from '../../lib/types';
import { useVoiceBars } from '../../lib/voiceMeter';
import {
  smartDestinationLabel,
  type SmartDestinationStatus,
} from '../../lib/smartDestination';

interface HomeRecordingBarProps {
  status: DictationStatus;
  initialized: boolean;
  recordingDuration: number;
  audioLevel?: number;
  audioLevelRef?: MutableRefObject<number>;
  smartDestinationStatus?: SmartDestinationStatus | null;
  smartDestinationAppName?: string | null;
  triggerKey: DictationKey;
  recordingMode: RecordingMode;
  meetingPhase: MeetingRuntimePhase;
  onRecord: () => void;
  onStop: () => void;
  /** Identifies the newest dictation; a change right after transcribing
   * plays the button's brief check (it never shows the text). */
  latestDictationId?: string | null;
  onTranscribeFile?: () => void;
  input?: DockInputProps;
  microphonePermission?: MicPermissionStatus;
}

function timer(seconds: number): string {
  const wholeSeconds = Math.max(0, Math.floor(seconds));
  return `${Math.floor(wholeSeconds / 60)}:${String(wholeSeconds % 60).padStart(2, '0')}`;
}

/** Keep a small, legible curve in silence. The live level scales its amplitude. */
const WAVE_REST = 0.28;
/** How long the check stays in the button after a dictation lands. */
export const HOME_DONE_MS = 1400;
/** How long after transcribing ends a new dictation still counts as its result. */
const LANDING_GRACE_MS = 1500;

/** The button's check after a dictation lands: drawn once, then the mic returns. */
function useDoneCheck(status: DictationStatus, latestDictationId: string | null): boolean {
  const [done, setDone] = useState(false);
  // Until when a newest-dictation change is this recording's result: open while
  // transcribing, then briefly after (the history entry can trail the status).
  const armedUntilRef = useRef(0);
  const latestRef = useRef(latestDictationId);
  useEffect(() => {
    if (status === 'processing') armedUntilRef.current = Number.POSITIVE_INFINITY;
    else if (status === 'starting' || status === 'recording') {
      // A new recording owns the button: drop any check from the last one.
      armedUntilRef.current = 0;
      setDone(false);
    } else if (armedUntilRef.current === Number.POSITIVE_INFINITY) {
      armedUntilRef.current = Date.now() + LANDING_GRACE_MS;
    }
  }, [status]);
  useEffect(() => {
    const changed = latestRef.current !== latestDictationId;
    latestRef.current = latestDictationId;
    if (!changed || !latestDictationId || Date.now() > armedUntilRef.current) return;
    armedUntilRef.current = 0;
    setDone(true);
  }, [latestDictationId]);
  useEffect(() => {
    if (!done) return;
    const timer = setTimeout(() => setDone(false), HOME_DONE_MS);
    return () => clearTimeout(timer);
  }, [done]);
  return done;
}

function Shortcut({ triggerKey }: { triggerKey: DictationKey }) {
  return <kbd className="home-talk-key">{dictationKeyLabel(triggerKey)}</kbd>;
}

export function HomeRecordingBar({
  status,
  initialized,
  recordingDuration,
  audioLevel = 0,
  audioLevelRef,
  smartDestinationStatus = null,
  smartDestinationAppName = null,
  triggerKey,
  recordingMode,
  meetingPhase,
  onRecord,
  onStop,
  onTranscribeFile,
  input,
  microphonePermission = 'unknown',
  latestDictationId = null,
}: HomeRecordingBarProps) {
  const [recoveryError, setRecoveryError] = useState(false);
  const micDenied = microphonePermission === 'denied';
  const isCapturing = status === 'starting' || status === 'recording';
  const busy = status === 'processing' || status === 'recovering';
  const meetingBusy = meetingPhase !== 'idle' && meetingPhase !== 'failed';
  // Read the level once per frame without re-rendering the dock.
  const localLevelRef = useRef(0);
  localLevelRef.current = status === 'recording' ? audioLevel : 0;
  const effectiveLevelRef = audioLevelRef ?? localLevelRef;
  const waveRef = useRef<(HTMLElement | null)[]>([]);
  useVoiceBars(waveRef, effectiveLevelRef, status === 'recording', { count: 1, rest: WAVE_REST });
  const done = useDoneCheck(status, latestDictationId) && !isCapturing && !busy;
  const destinationLabel = (status === 'recording' || status === 'processing')
    && smartDestinationStatus
    ? smartDestinationLabel(smartDestinationStatus, smartDestinationAppName)
    : null;

  let title: string;
  let hint: ReactNode;
  if (status === 'starting') {
    title = 'Connecting to your microphone…';
    hint = 'Click to cancel';
  } else if (status === 'recording') {
    title = 'Listening';
    hint = 'Click to stop';
  } else if (status === 'processing') {
    title = 'Writing it out…';
    hint = 'Your text will be copied when it’s ready';
  } else if (status === 'recovering') {
    title = 'Reconnecting your microphone…';
    hint = 'This can take a moment';
  } else if (meetingBusy) {
    title = 'Notetaker is running';
    hint = 'Dictation is available when the meeting ends';
  } else if (!initialized) {
    title = 'Getting ready…';
    hint = 'This takes a moment the first time';
  } else {
    title = 'Dictate';
    hint = <Shortcut triggerKey={triggerKey} />;
  }

  const waiting = busy || meetingBusy || !initialized;
  const showMicRecovery = micDenied && !isCapturing && !busy;

  const shortcut = status === 'idle' && !waiting ? `${recordingShortcutHint(recordingMode, triggerKey)} in any app` : undefined;
  return (
    <section className="home-talk" aria-label="Dictation controls" data-state={isCapturing ? 'capturing' : showMicRecovery || waiting ? 'waiting' : 'ready'} data-done={done || undefined}>
      {input && !showMicRecovery && <DockMicrophone input={input} disabled={input.suspended || status !== 'idle' || waiting} />}
      {showMicRecovery ? (
        <div className="home-mic-recovery">
          <button type="button" className="home-talk-action" disabled aria-disabled="true" aria-label="Start dictation — microphone access required">
            <span className="home-talk-button" aria-hidden="true"><Mic className="home-talk-icon" strokeWidth={2.2} /></span>
          </button>
          <div className="home-mic-recovery-copy">
            <p role="status"><span className="home-warning-dot" aria-hidden="true" />Murmur can't hear you. Allow microphone access in System Settings.</p>
            <DashboardAction variant="primary" onActivate={() => {
              setRecoveryError(false);
              void openMicrophoneSettings().catch(() => setRecoveryError(true));
            }}>Open System Settings…</DashboardAction>
            {recoveryError && <p role="alert">Couldn’t open System Settings. Open Privacy &amp; Security → Microphone.</p>}
          </div>
        </div>
      ) : <button
        type="button"
        data-testid="home-record-button"
        className="home-talk-action"
        onClick={() => void (isCapturing ? onStop() : onRecord())}
        title={shortcut}
        aria-description={shortcut}
        disabled={waiting && !isCapturing}
      >
        <span className="home-talk-button" aria-hidden="true">
          {isCapturing
            ? <>
              {/* The button is the meter; hover or focus shows what a click does. */}
              <span className="home-record-waveform" ref={(el) => { waveRef.current[0] = el; }}>
                <MurmurWave />
              </span>
              <Square aria-hidden="true" className="home-talk-icon home-talk-stop" fill="currentColor" strokeWidth={0} />
            </>
            : busy || !initialized
              ? <span aria-hidden="true" className="home-talk-spinner" />
              : done
                ? <svg className="home-talk-icon home-talk-check" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                  strokeWidth={2.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path pathLength={1} d="M5 12.5l4.5 4.5L19 7.5" />
                </svg>
                : <MurmurWave className="home-talk-icon" />}
        </span>

        <span className="home-talk-text" aria-live="polite">
          <span className="home-talk-title">
            <strong>{title}{status === 'recording' && <span aria-hidden="true"> · {timer(recordingDuration)}</span>}</strong>
          </span>
          {done && <span className="sr-only">Dictation saved</span>}
          <span className="home-talk-hint">
            {destinationLabel ? <>
              <span
                className="home-talk-destination"
                aria-label={`Destination: ${destinationLabel}`}
              >
                {destinationLabel}
              </span>
              {isCapturing && <span className="sr-only">. Stop dictation</span>}
            </> : hint}
          </span>
        </span>
      </button>}
      {onTranscribeFile && (
        <button type="button" className="daybook-import" aria-label="Import audio" title="Transcribe an audio or video file…" onClick={onTranscribeFile}>
          <FileUp size={17} strokeWidth={1.65} aria-hidden="true" />
          <span>Import audio</span>
        </button>
      )}
    </section>
  );
}
