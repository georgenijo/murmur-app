import { invoke } from '@tauri-apps/api/core';
import { trackPageJob } from './pageWork';
import type { SmartAutoMicrophoneRequest } from './settings';
import { save } from '@tauri-apps/plugin-dialog';

export type SystemAudioPermissionState = 'unknown' | 'granted' | 'denied' | 'unsupported';

/**
 * Authorization and capture health are independent. A granted tap on a silent
 * Mac reports `permission: 'granted'` with `audioFlowing: false`, which is a
 * healthy result and not a permission problem.
 */
export interface SystemAudioAccess {
  permission: SystemAudioPermissionState;
  captureReady: boolean;
  audioFlowing: boolean;
  needsRelaunch: boolean;
}
export type MeetingRuntimePhase = 'idle' | 'starting' | 'recording' | 'stopping' | 'processing' | 'failed';
export type MeetingSessionStatus = 'active' | 'complete' | 'interrupted' | 'failed';
export type MeetingSegmentStatus = 'pending' | 'final' | 'failed';
export type MeetingSpeaker = 'me' | 'them';
export type EchoCancellationBypassReason =
  | 'initializationFailed'
  | 'unsupportedFormat'
  | 'renderDiscontinuity'
  | 'processorFailed'
  | 'processingBacklog';
export type MeetingEchoCancellationRuntime =
  | { state: 'off' }
  | { state: 'starting' }
  | { state: 'active' }
  | { state: 'recovering'; reason: EchoCancellationBypassReason; episode: number; attempt: number; maxAttempts: number }
  | { state: 'bypassed'; reason: EchoCancellationBypassReason };

export interface MeetingRuntimeStatus {
  generation: number;
  sessionId: string | null;
  discardedSessionId?: string;
  phase: MeetingRuntimePhase;
  elapsedMs: number;
  microphoneActive: boolean;
  systemAudioActive: boolean;
  echoCancellation: MeetingEchoCancellationRuntime;
  errorCode: string | null;
}

export interface MeetingSession {
  id: string;
  title: string | null;
  titleSource: 'manual' | 'calendar' | 'generated' | null;
  attendees: string[];
  startedAtMs: number;
  endedAtMs: number | null;
  status: MeetingSessionStatus;
  modelName: string;
  language: string;
  smartPunctuation: boolean;
  retainAudio: boolean;
  durationMs: number;
  segmentCount: number;
  preview: string;
  errorCode: string | null;
}

export interface MeetingSegment {
  id: number;
  sessionId: string;
  speaker: MeetingSpeaker;
  remoteSpeakerId: number | null;
  sequence: number;
  startMs: number;
  endMs: number;
  status: MeetingSegmentStatus;
  text: string;
  audioAvailable: boolean;
  errorCode: string | null;
  /** The Them segment this Me segment re-recorded through the speakers. */
  echoOfSegmentId?: number | null;
}

export interface MeetingDetail {
  session: MeetingSession;
  segments: MeetingSegment[];
  labels: MeetingSpeakerLabels;
  remoteSpeakers: RemoteSpeakerLabel[];
  generated: GeneratedMeetingReview | null;
  review: SavedMeetingReview | null;
  activeDocument: MeetingReviewDocumentV1 | null;
  activeOrigin: ActiveReviewOrigin | null;
}

export interface MeetingSpeakerLabels { me: string; them: string }
export interface RemoteSpeakerLabel { speakerId: number; label: string }
export interface ReviewText { key: string; text: string; sourceSegmentIds: number[] }
export interface ReviewAction extends ReviewText { owner: string | null; dueDate: string | null }
export interface MeetingReviewDocumentV1 {
  schema: 'murmur.meeting-review.v1';
  summary: ReviewText;
  decisions: ReviewText[];
  actionItems: ReviewAction[];
  openQuestions: ReviewText[];
}
export interface GeneratedMeetingReview { revision: number; document: MeetingReviewDocumentV1 }
export interface SavedMeetingReview {
  revision: number;
  basedOnGeneratedRevision: number | null;
  document: MeetingReviewDocumentV1 | null;
}
export type ActiveReviewOrigin = 'generated' | 'reviewed';
export type MeetingReviewExportFormat = 'markdown' | 'text' | 'json' | 'srt' | 'vtt';
export const MEETING_EXPORT_FORMATS: {
  value: MeetingReviewExportFormat;
  label: string;
  extension: string;
}[] = [
  { value: 'markdown', label: 'Markdown', extension: 'md' },
  { value: 'text', label: 'Plain text', extension: 'txt' },
  { value: 'json', label: 'JSON', extension: 'json' },
  { value: 'srt', label: 'SubRip (.srt)', extension: 'srt' },
  { value: 'vtt', label: 'WebVTT (.vtt)', extension: 'vtt' },
];
export interface EditableReviewText { key: string; text: string }
export interface EditableReviewAction extends EditableReviewText { owner: string | null; dueDate: string | null }
export interface EditableReviewDocument {
  summary: EditableReviewText;
  decisions: EditableReviewText[];
  actionItems: EditableReviewAction[];
  openQuestions: EditableReviewText[];
}
export type NewReviewClaim =
  | { kind: 'decision' | 'open_question'; text: string; sourceSegmentIds: number[] }
  | { kind: 'action_item'; text: string; owner: string | null; dueDate: string | null; sourceSegmentIds: number[] };
export type ReviewEditBase =
  | { kind: 'labels_only' }
  | { kind: 'generated'; generatedRevision: number }
  | { kind: 'review'; reviewRevision: number };
export interface SaveMeetingReviewRequest {
  sessionId: string;
  expectedReviewRevision: number | null;
  base: ReviewEditBase;
  labels: MeetingSpeakerLabels;
  document: EditableReviewDocument | null;
  newClaims?: NewReviewClaim[];
}




export type MeetingSearchField = 'summary' | 'decision' | 'action_item' | 'open_question' | 'transcript' | 'title';

export const MEETING_SEARCH_FIELD_LABELS: Record<MeetingSearchField, string> = {
  summary: 'Summary', decision: 'Decision', action_item: 'Action item',
  open_question: 'Open question', transcript: 'Transcript', title: 'Title',
};

export interface MeetingPage {
  searchMatches: Record<string, MeetingSearchField[]>;
  sessions: MeetingSession[];
  total: number;
  offset: number;
  limit: number;
}

export interface StartMeetingOptions {
  microphone: string;
  smartAuto?: SmartAutoMicrophoneRequest | null;
  retainAudio: boolean;
  retentionDays: number;
  maxSessions: number;
  echoCancellation: boolean;
  diarization: boolean;
  suggestionToken?: string;
}

export interface DiarizationModelStatus {
  supported: boolean;
  installed: boolean;
  installing: boolean;
  bytes: number;
}

export const MEETING_DIARIZATION_MODEL_ID = 'meeting-diarization-coreml';

export const IDLE_MEETING_STATUS: MeetingRuntimeStatus = {
  generation: 0,
  sessionId: null,
  phase: 'idle',
  elapsedMs: 0,
  microphoneActive: false,
  systemAudioActive: false,
  echoCancellation: { state: 'off' },
  errorCode: null,
};

export async function getMeetingStatus(): Promise<MeetingRuntimeStatus> {
  return invoke('get_meeting_status');
}

export async function startMeeting(options: StartMeetingOptions): Promise<MeetingSession> {
  return invoke('start_meeting', {
    request: {
      deviceName: options.smartAuto ? null : options.microphone,
      ...(options.smartAuto ? { smartAuto: options.smartAuto } : {}),
      retainAudio: options.retainAudio,
      retentionDays: options.retentionDays === 0 ? null : options.retentionDays,
      maxSessions: options.maxSessions,
      echoCancellation: options.echoCancellation,
      diarization: options.diarization,
      ...(options.suggestionToken ? { suggestionToken: options.suggestionToken } : {}),
    },
  });
}

export async function getDiarizationModelStatus(): Promise<DiarizationModelStatus> {
  return invoke('get_diarization_model_status');
}

export async function downloadDiarizationModel(): Promise<void> {
  await trackPageJob(invoke('download_model', { modelName: MEETING_DIARIZATION_MODEL_ID }));
}

export async function removeDiarizationModel(): Promise<void> {
  await invoke('remove_diarization_model');
}

export async function renameMeetingRemoteSpeaker(
  sessionId: string,
  speakerId: number,
  label: string,
): Promise<MeetingDetail> {
  return invoke('rename_meeting_remote_speaker', { sessionId, speakerId, label });
}

export async function stopMeeting(): Promise<void> {
  await invoke('stop_meeting');
}

export async function listMeetings(query = '', offset = 0, limit = 50): Promise<MeetingPage> {
  return invoke('list_meetings', { query: query || null, offset, limit });
}

export async function getMeeting(id: string): Promise<MeetingDetail> {
  return invoke('get_meeting', { id });
}

export async function saveMeetingReview(request: SaveMeetingReviewRequest): Promise<MeetingDetail> {
  return invoke('save_meeting_review', { request });
}

export interface SaveMeetingMetadataRequest {
  sessionId: string;
  title: string | null;
  attendees: string[];
}

export async function saveMeetingMetadata(request: SaveMeetingMetadataRequest): Promise<MeetingDetail> {
  return invoke('save_meeting_metadata', { request });
}





export async function deleteMeeting(id: string): Promise<void> {
  await invoke('delete_meeting', { id });
}

export interface TrashedMeeting {
  id: string;
  startedAtMs: number;
  deletedAtMs: number;
  title: string | null;
  preview: string;
}

export async function listMeetingTrash(purgeExpired: boolean): Promise<TrashedMeeting[]> {
  return invoke('list_meeting_trash', { purgeExpired });
}

export async function restoreTrashedMeeting(id: string): Promise<void> {
  await invoke('restore_trashed_meeting', { id });
}

export async function deleteTrashedMeeting(id: string): Promise<void> {
  await invoke('delete_trashed_meeting', { id });
}

export async function emptyMeetingTrash(): Promise<void> {
  await invoke('empty_meeting_trash');
}

export async function deleteAllMeetings(): Promise<void> {
  await invoke('delete_all_meetings');
}

export async function getSystemAudioPermissionStatus(): Promise<SystemAudioPermissionState> {
  return invoke('get_system_audio_permission_status');
}

export async function requestSystemAudioPermission(): Promise<SystemAudioAccess> {
  return invoke('request_system_audio_permission');
}

export async function openSystemAudioPreferences(): Promise<void> {
  await invoke('open_system_audio_preferences');
}

export async function copyMeeting(id: string, format: MeetingReviewExportFormat): Promise<void> {
  const text = await invoke<string>('get_meeting_review_export', { id, format });
  await navigator.clipboard.writeText(text);
}

/** The meeting's local calendar date (YYYY-MM-DD), matching the date its header shows. */
export function meetingLocalDateStamp(startedAtMs: number): string {
  const date = new Date(startedAtMs);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export async function saveMeetingExport(
  id: string,
  startedAtMs: number,
  format: MeetingReviewExportFormat,
): Promise<string | null> {
  const extension = format === 'markdown' ? 'md' : format === 'text' ? 'txt' : format;
  const stamp = meetingLocalDateStamp(startedAtMs);
  const path = await save({
    defaultPath: `Murmur Meeting ${stamp}.${extension}`,
    filters: [{ name: `Murmur meeting ${format}`, extensions: [extension] }],
  });
  if (typeof path !== 'string' || path.length === 0) return null;
  await invoke('save_meeting_review_export', { id, format, path });
  return path;
}

export interface MeetingBundlePreview {
  audioSegments: number;
  audioBytes: number;
  unavailableSegments: number;
  maxAudioBytes: number;
}
export interface MeetingBundleReceipt { bytes: number; includedSegments: number; omittedSegments: number }

/** Segment count and total audio size of the with-audio bundle, shown before the save dialog. */
export async function previewMeetingBundle(id: string): Promise<MeetingBundlePreview> {
  return invoke<MeetingBundlePreview>('get_meeting_bundle_preview', { id });
}

/** Save the review document plus retained audio as a .zip; null when the dialog is cancelled. */
export async function saveMeetingBundle(
  id: string,
  startedAtMs: number,
  format: MeetingReviewExportFormat,
): Promise<{ path: string; receipt: MeetingBundleReceipt } | null> {
  const stamp = meetingLocalDateStamp(startedAtMs);
  const path = await save({
    defaultPath: `Murmur Meeting ${stamp}.zip`,
    filters: [{ name: 'Murmur meeting with audio', extensions: ['zip'] }],
  });
  if (typeof path !== 'string' || path.length === 0) return null;
  const receipt = await invoke<MeetingBundleReceipt>('save_meeting_bundle_export', { id, format, path });
  return { path, receipt };
}

export function formatBundleSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/** Human duration for meeting lists and headers, e.g. "45 sec", "18 min", "1 hr 5 min". */
export function formatMeetingDuration(ms: number): string {
  const totalMinutes = Math.floor(Math.max(0, ms) / 60_000);
  if (totalMinutes < 1) return `${Math.max(0, Math.round(ms / 1000))} sec`;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) return `${minutes} min`;
  return minutes === 0 ? `${hours} hr` : `${hours} hr ${minutes} min`;
}

export function formatMeetingTimestamp(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainder = seconds % 60;
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, '0')}:${String(remainder).padStart(2, '0')}`
    : `${minutes}:${String(remainder).padStart(2, '0')}`;
}

export function echoCancellationNotice(status: MeetingEchoCancellationRuntime): string | null {
  switch (status.state) {
    case 'recovering':
      return `Echo reduction paused. Keeping your microphone audio as recorded while it restarts (${status.attempt} of ${status.maxAttempts}).`;
    case 'bypassed':
      return 'Echo reduction is off for the rest of this meeting. Your microphone audio is kept as recorded.';
    case 'off':
    case 'starting':
    case 'active':
      return null;
  }
}

export function orderedMeetingSegments(segments: MeetingSegment[], limit = 200): MeetingSegment[] {
  const maxItems = Math.max(1, limit);
  // Fast path: already strictly sorted with unique IDs (the common case when
  // streaming monotonic segments in live meeting capture).
  if (segments.length >= 2) {
    let strictlyOrdered = true;
    for (let i = 1; i < segments.length; i += 1) {
      const prev = segments[i - 1];
      const curr = segments[i];
      if (curr.startMs < prev.startMs || (curr.startMs === prev.startMs && curr.id <= prev.id)) {
        strictlyOrdered = false;
        break;
      }
    }
    if (strictlyOrdered) {
      // Ensure no duplicate IDs exist (IDs can differ in ordering only if startMs differed).
      const seen = new Set<number>();
      let unique = true;
      for (let i = 0; i < segments.length; i += 1) {
        const id = segments[i].id;
        if (seen.has(id)) { unique = false; break; }
        seen.add(id);
      }
      if (unique) {
        return segments.length > maxItems ? segments.slice(-maxItems) : segments;
      }
    }
  } else if (segments.length <= 1) {
    return segments;
  }
  return [...new Map(segments.map((segment) => [segment.id, segment])).values()]
    .sort((left, right) => left.startMs - right.startMs || left.id - right.id)
    .slice(-maxItems);
}

export function meetingSegmentDisplayLabel(
  segment: MeetingSegment,
  labels: MeetingSpeakerLabels,
  remoteSpeakers: RemoteSpeakerLabel[],
): string {
  if (segment.speaker === 'me') return labels.me;
  if (segment.remoteSpeakerId === null) return labels.them;
  return remoteSpeakers.find((speaker) => speaker.speakerId === segment.remoteSpeakerId)?.label
    ?? labels.them;
}

/** The readable transcript the primary Copy button puts on the clipboard:
 * an optional title line, then one `[m:ss] Speaker: text` line per segment in
 * the order given. Review-export markup stays in the Export formats. */
export function formatMeetingTranscript(
  title: string | null,
  segments: MeetingSegment[],
  labels: MeetingSpeakerLabels,
  remoteSpeakers: RemoteSpeakerLabel[],
): string {
  const lines = segments.map((segment) => {
    const text = segment.status === 'final' ? segment.text
      : segment.status === 'pending' ? '[transcription pending]' : '[transcription failed]';
    return `[${formatMeetingTimestamp(segment.startMs)}] ${meetingSegmentDisplayLabel(segment, labels, remoteSpeakers)}: ${text}`;
  });
  const heading = title?.trim();
  return `${heading ? `${heading}\n\n` : ''}${lines.join('\n')}\n`;
}

export async function copyMeetingTranscript(text: string): Promise<void> {
  await navigator.clipboard.writeText(text);
}

export function meetingErrorMessage(code: string | null): string | null {
  if (!code) return null;
  const messages: Record<string, string> = {
    unsupported_os: 'Meeting capture requires macOS 14.2 or newer.',
    system_audio_permission_denied: 'System Audio access was denied.',
    microphone_permission_denied: 'Microphone access was denied.',
    microphone_unavailable: 'The selected microphone is unavailable.',
    system_audio_unavailable: 'System Audio capture is unavailable.',
    system_audio_callback_stalled: 'System Audio stopped delivering audio.',
    microphone_callback_stalled: 'The microphone stopped delivering audio.',
    permission_prompt_timeout: "The macOS System Audio prompt wasn't answered in time. Start the meeting again and choose Allow.",
    capture_setup_timeout: 'Core Audio stalled while starting capture. Quit other audio capture apps and try again.',
    capture_backlog: 'Audio processing could not keep up safely.',
    capture_stop_timeout: 'The capture worker did not stop cleanly. Murmur forced it to exit.',
    termination_unconfirmed: 'The capture worker could not be confirmed stopped. Restart Murmur before recording again.',
    protocol_error: 'The signed capture worker returned an invalid response.',
    spool_failed: 'A meeting audio chunk could not be stored safely.',
    transcription_failed: 'A meeting transcript chunk could not be transcribed.',
    store_unavailable: 'The local meeting transcript store is unavailable.',
  };
  return messages[code] ?? 'Meeting capture stopped unexpectedly.';
}

/** Start the clipboard write in the menu gesture. WebKit drops user activation
 * across the asynchronous IPC read, but accepts a promised ClipboardItem. */
export async function copySavedTranscript(id: string, current: () => boolean): Promise<void> {
  const text = async () => {
    const detail = await getMeeting(id);
    if (!current() || detail.session.id !== id) throw new Error('Meeting selection changed.');
    return formatMeetingTranscript(detail.session.title,
      detail.segments.filter(segment => segment.echoOfSegmentId == null), detail.labels, detail.remoteSpeakers);
  };
  if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
    const item = new ClipboardItem({ 'text/plain': text().then(value => new Blob([value], { type: 'text/plain' })) });
    await navigator.clipboard.write([item]);
  } else {
    const value = await text();
    if (current()) await copyMeetingTranscript(value);
  }
}
