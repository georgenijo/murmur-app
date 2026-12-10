import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { Ellipsis, RotateCw, TriangleAlert } from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import {
  checkAccessibilityRestartNeeded,
  checkMicrophonePermissionStatus,
  openMicrophoneSettings,
  requestAccessibilityPermission,
  resetAccessibilityPermission,
  resetMicrophonePermission,
  restartMurmurForPermission,
  type AccessibilityRequestOutcome,
  type MicPermissionStatus,
} from '../lib/dictation';
import {
  ACCESSIBILITY_RESTART_NOTICE,
  accessibilityOutcomeMessage,
  microphoneResetMessage,
  permissionErrorMessage,
} from '../lib/permissionOutcome';
import { openSystemAudioPreferences, type SystemAudioAccess, type SystemAudioPermissionState } from '../lib/meetings';
import { NoticeDismiss, NoticeGlyph } from './ui/Notice';

interface PermissionStatus {
  microphone: MicPermissionStatus;
  accessibility: 'unknown' | 'granted' | 'denied';
  /** Accessibility is on, but this running copy cannot use it until it restarts. */
  accessibilityRestartNeeded: boolean;
  systemAudio: SystemAudioPermissionState;
}

/**
 * Whether a microphone status should render as a hard "denied" banner. Only a
 * genuine TCC denial (or restriction) blocks recording; "notDetermined" (no TCC
 * entry yet, common after a rebuild/move) and "unknown" (a transient probe
 * glitch) must NOT false-negative as denied (issue #190).
 */
function isMicHardDenied(status: MicPermissionStatus): boolean {
  return status === 'denied';
}

function PermissionsBanner({ microphoneInHome = false }: { microphoneInHome?: boolean }) {
  const [permissions, setPermissions] = useState<PermissionStatus>({
    microphone: 'unknown',
    accessibility: 'unknown',
    accessibilityRestartNeeded: false,
    systemAudio: 'unknown',
  });
  const [dismissed, setDismissed] = useState(false);
  const [checking, setChecking] = useState(true);
  const [resetError, setResetError] = useState<string | null>(null);
  const [micResetError, setMicResetError] = useState<string | null>(null);
  // What the last Accessibility or Microphone action did, shown in the banner.
  const [actionNote, setActionNote] = useState<string | null>(null);
  // A restart is on its way. Never cleared or dismissed (the process is about to
  // end), so Murmur cannot restart without a visible reason.
  const [restartPending, setRestartPending] = useState<string | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);

  const systemAudioRevision = useRef(0);
  // Permission state the last action note was about; the note is dropped when it changes.
  const stateSignature = useRef<string | null>(null);

  const checkPermissions = useCallback(async () => {
    const revision = systemAudioRevision.current;
    setChecking(true);
    try {
      // Check accessibility permission via Tauri command
      const [hasAccessibility, restartNeeded, systemAudio] = await Promise.all([
        invoke<boolean>('check_accessibility_permission'),
        checkAccessibilityRestartNeeded().catch(() => false),
        invoke<SystemAudioPermissionState>('get_system_audio_permission_status').catch(() => 'unknown' as const),
      ]);

      // Check microphone via native TCC status query (issue #177).
      // Must NOT use getUserMedia here: opening the mic spins up voice-processing
      // I/O, which ducks all other system audio on every window focus.
      //
      // Use the 4-state status (not the bool probe) so a transient
      // "notDetermined"/"unknown" never collapses to a hard "denied" banner
      // after a dev rebuild or app move (issue #190).
      let micStatus: MicPermissionStatus = 'unknown';
      try {
        micStatus = await checkMicrophonePermissionStatus();
      } catch {
        micStatus = 'unknown';
      }

      const signature = `${micStatus === 'denied'}|${hasAccessibility}|${restartNeeded}`;
      if (stateSignature.current !== null && stateSignature.current !== signature) setActionNote(null);
      stateSignature.current = signature;
      setPermissions((current) => ({
        microphone: micStatus,
        accessibility: hasAccessibility ? 'granted' : 'denied',
        accessibilityRestartNeeded: hasAccessibility && restartNeeded,
        systemAudio: revision === systemAudioRevision.current ? systemAudio : current.systemAudio,
      }));
    } catch (error) {
      console.error('Failed to check permissions:', error);
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    checkPermissions();

    // Re-check when window gains focus (user might have granted permission)
    window.addEventListener('focus', checkPermissions);
    return () => window.removeEventListener('focus', checkPermissions);
  }, [checkPermissions]);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    listen<SystemAudioAccess>('system-audio-permission-changed', (event) => {
      ++systemAudioRevision.current;
      setActionNote(null);
      setPermissions((current) => ({ ...current, systemAudio: event.payload.permission }));
      if (event.payload.permission === 'denied') setDismissed(false);
    }).then((fn) => {
      if (disposed) fn(); else unlisten = fn;
    }).catch(() => {
      // Unit tests and non-Tauri previews do not expose the native event bridge.
    });
    return () => { disposed = true; unlisten?.(); };
  }, []);

  const noteAccessibilityOutcome = (outcome: AccessibilityRequestOutcome) => {
    const message = accessibilityOutcomeMessage(outcome);
    setActionNote(message);
    if (message && (outcome === 'restarting' || outcome === 'restart_pending')) setRestartPending(message);
  };

  const handleOpenAccessibility = async () => {
    setActionNote(null);
    try {
      noteAccessibilityOutcome(await requestAccessibilityPermission());
    } catch (error) {
      setActionNote(permissionErrorMessage(error, "Couldn't open the Accessibility request."));
    }
  };

  const handleRestartMurmur = async () => {
    setActionNote(null);
    try {
      await restartMurmurForPermission();
      const message = 'Murmur is restarting to finish turning on Accessibility.';
      setActionNote(message);
      setRestartPending(message);
    } catch (error) {
      setActionNote(permissionErrorMessage(error, "Couldn't restart Murmur."));
    }
  };

  useEffect(() => {
    let disposed = false;
    const unlisteners: Array<() => void> = [];
    const subscribe = (name: string, handler: () => void) => {
      listen(name, handler).then((fn) => {
        if (disposed) fn(); else unlisteners.push(fn);
      }).catch(() => {
        // Unit tests and non-Tauri previews do not expose the native event bridge.
      });
    };
    // A real Accessibility query was refused while trusted: show the notice now,
    // not at the next window focus.
    subscribe('accessibility-restart-needed', () => { void checkPermissions(); });
    // Whoever asked for it, a restart is scheduled: say so.
    subscribe('permission-relaunch-scheduled', () => {
      setRestartPending((current) => current ?? 'Murmur is restarting to finish a permission change.');
    });
    return () => { disposed = true; unlisteners.forEach((fn) => fn()); };
  }, [checkPermissions]);

  const handleOpenMicrophone = async () => {
    await openMicrophoneSettings();
  };

  const handleResetAccessibility = async () => {
    setResetError(null);
    try {
      noteAccessibilityOutcome(await resetAccessibilityPermission());
    } catch (error) {
      console.error('Failed to reset accessibility permission:', error);
      setResetError(
        permissionErrorMessage(error, "Couldn't reset the Accessibility entry. Check the logs for details."),
      );
    } finally {
      checkPermissions();
    }
  };

  const handleResetMicrophone = async () => {
    setMicResetError(null);
    try {
      const message = microphoneResetMessage(await resetMicrophonePermission());
      setActionNote(message);
      setRestartPending(message);
    } catch (error) {
      console.error('Failed to reset microphone permission:', error);
      setMicResetError(
        permissionErrorMessage(error, "Couldn't reset the Microphone entry. Check the logs for details."),
      );
    } finally {
      checkPermissions();
    }
  };

  const micDenied = isMicHardDenied(permissions.microphone);
  const systemAudioDenied = permissions.systemAudio === 'denied';
  // Only a genuine denial blocks recording; treat notDetermined/unknown as "fine
  // for now" so the banner doesn't surface a false-negative (issue #190).
  const micOk = !micDenied;
  const allGranted = micOk && permissions.accessibility === 'granted' && !systemAudioDenied;

  // Accessibility is on but this copy cannot use it yet: a notice, never an automatic restart.
  const restartNotice = permissions.accessibilityRestartNeeded && micOk && !systemAudioDenied;

  if (restartPending) {
    // Informational, not a request: neutral, and never dismissible.
    return (
      <div role="status" aria-label="Restart pending" data-tone="neutral" className="permissions-banner ui-notice">
        <NoticeGlyph><RotateCw strokeWidth={2} /></NoticeGlyph>
        <span className="ui-notice-text" title={restartPending}>{restartPending}</span>
      </div>
    );
  }

  if (dismissed || (allGranted && !restartNotice) || checking || (microphoneInHome && micDenied && permissions.accessibility === 'granted' && !systemAudioDenied)) {
    return null;
  }

  const needsAccessibility = permissions.accessibility !== 'granted';
  const message = restartNotice
    ? ACCESSIBILITY_RESTART_NOTICE
    : systemAudioDenied
    ? 'Meetings need System Audio access'
    : micDenied && needsAccessibility
    ? 'Murmur needs Microphone and Accessibility access'
    : micDenied
      ? 'Microphone access is off'
      : 'Auto-paste needs Accessibility access';

  const shownMessage = actionNote ?? message;

  return (
    <div role="region" aria-label="Permission warning" data-tone="warning" className="permissions-banner ui-notice">
      <NoticeGlyph><TriangleAlert strokeWidth={2} /></NoticeGlyph>
      <span className="ui-notice-text" title={shownMessage}>{shownMessage}</span>
      <button
        type="button"
        onClick={() => void (restartNotice
          ? handleRestartMurmur()
          : systemAudioDenied
            ? openSystemAudioPreferences()
            : micDenied
              ? handleOpenMicrophone()
              : handleOpenAccessibility())}
        className="ui-notice-action"
      >
        {restartNotice ? 'Restart Murmur' : 'Open System Settings…'}
      </button>
      <details
        open={moreOpen}
        onToggle={(event) => setMoreOpen(event.currentTarget.open)}
        className="relative shrink-0"
      >
        <summary aria-label="More permission options" title="More" className="ui-icon-button cursor-pointer list-none">
          <Ellipsis aria-hidden="true" strokeWidth={2} />
        </summary>
        <div className="permissions-banner-menu dialog-popover">
          <button type="button" onClick={checkPermissions} className="permissions-banner-menu-item">
            Re-check permissions
          </button>
          {micDenied && (
            <div className="permissions-banner-menu-group">
              <button type="button" onClick={handleResetMicrophone} className="permissions-banner-menu-item">
                Reset microphone permission…
              </button>
              <p>Clears the stale entry and restarts Murmur. macOS asks again when you next record.</p>
              {micResetError && <p role="alert" className="permissions-banner-menu-error">{micResetError}</p>}
            </div>
          )}
          {needsAccessibility && (
            <div className="permissions-banner-menu-group">
              <button type="button" onClick={handleResetAccessibility} className="permissions-banner-menu-item">
                Reset Accessibility permission…
              </button>
              <p>Clears the stale entry and restarts Murmur. Turn it on when macOS asks.</p>
              {resetError && <p role="alert" className="permissions-banner-menu-error">{resetError}</p>}
            </div>
          )}
        </div>
      </details>
      <NoticeDismiss label="Dismiss" onClick={() => setDismissed(true)} />
    </div>
  );
}

// Its only prop is a boolean, so skip the ~47/s App re-renders that the
// recording audio level causes while the main window is visible.
const MemoPermissionsBanner = memo(PermissionsBanner);
export { MemoPermissionsBanner as PermissionsBanner };
