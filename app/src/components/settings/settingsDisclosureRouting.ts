import type { Settings } from '../../lib/settings';

/** Explicit owner routes: search reveals UI state, never backend preferences. */
export const ADVANCED_TARGETS: Record<string, readonly string[]> = {
  general: ['overlay-calibration', 'reset-statistics'],
  recording: ['standby', 'standby-window', 'pre-roll', 'sound-cues', 'sound-volume', 'sound-preview', 'meeting-cues', 'smart-auto-stop'],
  text: ['developer-terms', 'project-scan', 'smart-correction', 'fuzzy-correction', 'homophone-context', 'smart-formatting', 'voice-commands'],
  delivery: ['app-overrides'],
  meetings: ['meeting-retention', 'meeting-session-limit', 'meeting-echo-cancellation', 'meeting-fast-open', 'skip-unchanged-meeting-backup', 'meeting-windowed-transcript'],
  'ai-transcription': ['model-idle-timeout', 'resumable-coreml-install', 'disk-backed-import'],
};

export function visibleSettingsTarget(target: string, settings: Settings): string {
  if (['paste-delay', 'smart-destination'].includes(target) && !settings.autoPaste) return 'auto-paste';
  if (target === 'paste-delay' && (settings.saveTranscript || settings.saveAudio)) return 'auto-paste';
  if (['cleanup-filler', 'cleanup-capitalize'].includes(target) && !settings.cleanupEnabled) return 'cleanup';
  if (target === 'project-scan' && !settings.codeVocabEnabled) return 'developer-terms';
  if (['fuzzy-correction', 'homophone-context'].includes(target) && !settings.correctionEnabled) return 'smart-correction';
  if (['standby-window', 'pre-roll'].includes(target) && !settings.captureStandbyEnabled) return 'standby';
  if (['sound-volume', 'sound-preview', 'meeting-cues'].includes(target) && !settings.soundCuesEnabled) return 'sound-cues';
  if (target === 'meeting-speaker-model' && !settings.meetingDiarization) return 'meeting-speakers';
  if (target === 'hotkey-feedback' && settings.recordingMode === 'hold_down') return 'recording-trigger';
  if (['lid-closed-trigger-key', 'paste-last-lid-closed'].includes(target) && !settings.lidClosedKeyEnabled) return 'lid-closed-key';
  if (target === 'meeting-calendar' && !settings.meetingSuggestionsEnabled) return 'meeting-suggestions';
  return target;
}
