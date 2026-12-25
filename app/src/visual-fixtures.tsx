import App from './App';
import { AppSurface } from './components/ui/AppSurface';
import React from 'react';
import ReactDOM from 'react-dom/client';
import { Channel } from '@tauri-apps/api/core';
import { useAutoUpdater } from './lib/hooks/useAutoUpdater';
import { mockIPC } from '@tauri-apps/api/mocks';
import { emit } from '@tauri-apps/api/event';
import { MainHeader } from './components/MainHeader';
import { ModelDownloader } from './components/ModelDownloader';
import { DictationDiagnosticsView } from './components/log-viewer/DictationDiagnosticsView';
import { RunsView } from './components/log-viewer/RunsView';
import { OnboardingFlow } from './components/onboarding/OnboardingFlow';
import { CommandPalette } from './components/CommandPalette';
import { AboutModal } from './components/AboutModal';
import { WhatsNewModal } from './components/WhatsNewModal';
import { DictationPreviewCard } from './components/dictation-preview/DictationPreviewApp';
import { HomeDashboard } from './components/home/HomeDashboard';
import { InsightsView } from './components/home/InsightsView';
import { MeetingsPanel } from './components/history/MeetingsPanel';
import { Button, Input } from './components/ui/FormControls';
import { Select } from './components/ui/Select';
import AnimatedSwitch from './components/ui/animated-switch/animated-switch';
import { SettingsSection } from './components/settings/SettingsSection';
import { SettingsRow, SettingsCard, SettingsUnavailableGroup } from './components/settings/SettingsRow';
import { SettingToggle } from './components/settings/SettingToggle';
import type { SettingsEditorTab } from './components/settings/SettingsEditorsWindow';
import { SettingsPanel } from './components/settings/SettingsPanel';
import { SettingsBranch } from './components/settings/SettingsBranch';
import { UpdateIndicator } from './components/UpdateIndicator';
import { UpdateModal } from './components/UpdateModal';
import { Copy, Folder } from 'lucide-react';
import { MiddleTruncate } from './components/ui/middle-truncate';
import { DashboardAction } from './components/ui/DashboardPrimitives';
import { AnimatedDropdown, AnimatedDropdownTrigger, AnimatedDropdownContent, AnimatedDropdownItem, AnimatedDropdownSeparator } from './components/ui/animated-dropdown/animated-dropdown';
import { FluidTooltip } from './components/ui/fluid-tooltip/fluid-tooltip';
import { DiscoveryHintToast } from './components/DiscoveryHintToast';
import { MainErrorBanner } from './components/MainErrorBanner';
import { PermissionsBanner } from './components/PermissionsBanner';
import { FileTranscriptionToasts } from './components/FileTranscriptionToasts';
import type { QueueItem } from './lib/fileQueue';
import { OverlayIsland } from './components/overlay/OverlayIsland';
import { OverlayPill } from './components/overlay/OverlayPill';
import overlayGeometryFixture from './components/overlay/overlay-geometry.fixture.json';
import type { OverlayGeometry } from './lib/overlayGeometry';
import type { ModelUnavailableReason } from './lib/modelUnavailable';
import { DEFAULT_SETTINGS, type LidState, type Settings } from './lib/settings';
import { AppearanceProvider } from './lib/hooks/useAppearance';
import type { DictationStatus } from './lib/types';
import type { MainDestination } from './lib/homeDashboard';
import { removeHistoryEntries, toggleHistoryEntryPinned, type HistoryEntry } from './lib/history';
import { dayKey, loadStats } from './lib/stats';
import { getUpdateReleaseNotes } from './lib/updater';
import { sanitizeActivityStats } from './lib/activityStats';
import { useMeetings } from './lib/hooks/useMeetings';
import type { MeetingSession } from './lib/meetings';
import { DEFAULT_THEME, OPENCODE_THEME, applyResolvedTheme, parseVsCodeThemeFile, resolveTheme, type ThemeConfigV1 } from './lib/appearance';
import { createAppearanceDocument } from './lib/appearance/storage';
import { VoiceIslandFixture } from './visual-fixtures/VoiceIslandFixture';
import { transcriptPaletteCommands } from './lib/paletteTranscripts';
import './styles.css';

const query = new URLSearchParams(window.location.search);
const requestedState = query.get('state') ?? 'idle';
const trashFixture = requestedState === 'trash-flow';
const fixtureVocabularySuggestions = query.get('suggestions') === '1';
const longSpeakerLabels = query.get('speaker-labels') === 'long';
const homeFixture = query.get('proposal') ?? requestedState;
const copyFixture = requestedState === 'settings-copy';
const appearance = query.get('appearance') === 'dark' ? 'dark' : 'light';
const importedThemeFixture = query.get('theme');
const status: DictationStatus = requestedState === 'recording'
  ? 'recording'
  : requestedState === 'processing'
    ? 'processing'
    : requestedState === 'update-recovering'
      ? 'recovering'
      : 'idle';

const importedThemeFixtures: Record<string, ThemeConfigV1> = {
  opencode: OPENCODE_THEME,
  'flat-dark': parseVsCodeThemeFile({
    name: 'Flat dark',
    type: 'dark',
    colors: {
      'editor.background': '#111111',
      'editor.foreground': '#c4c4cc',
      'sideBar.background': '#111111',
      'panel.background': '#111111',
      'menu.background': '#111111',
      'panel.border': '#111111',
      'focusBorder': '#999999',
    },
  }).theme,
  'open-vsx-low-contrast': {
    version: 1,
    presetId: 'custom',
    accent: '#b8b8b8',
    light: {
      background: '#ededed',
      surface: '#ebebeb',
      'on-surface': '#dedede',
      'on-surface-variant': '#d7d7d7',
      'outline-variant': '#e3e3e3',
    },
    dark: {
      background: '#25282b',
      surface: '#272a2d',
      'on-surface': '#303438',
      'on-surface-variant': '#34383c',
      'outline-variant': '#2d3135',
    },
  },
  'open-vsx-high-saturation': {
    version: 1,
    presetId: 'custom',
    accent: '#ff00d4',
    light: {
      background: '#fff500',
      surface: '#00f5ff',
      'on-surface': '#ff00d4',
      'on-surface-variant': '#002bff',
      'outline-variant': '#ff3b00',
    },
    dark: {
      background: '#19002f',
      surface: '#001b51',
      'on-surface': '#ff2bd6',
      'on-surface-variant': '#00f5ff',
      'outline-variant': '#ff4d00',
    },
  },
};

const importedTheme = importedThemeFixture
  ? importedThemeFixtures[importedThemeFixture]
  : undefined;
if (importedTheme) applyResolvedTheme(resolveTheme(importedTheme, appearance));
else if (appearance === 'dark') applyResolvedTheme(resolveTheme(DEFAULT_THEME, appearance));
else document.documentElement.dataset.appearance = appearance;

const shortUpdateNotes = `## What's Changed

- Faster local transcription.
- More reliable microphone startup.
- Clearer recording controls.`;

const longUpdateNotes = `## New Features

- Smart Auto can select from approved microphones with recent signal.
- Meeting review can assign local names to remote speakers.

## Bug Fixes

- Microphone inventory excludes output-only devices.
- Recording diagnostics report post-stop delivery latency accurately.
- Private capture review keeps transcript text collapsed by default.
- The notch restores its active state after a webview reload.
- Markdown links follow CommonMark heading rules.

## Other Changes

- Settings use consistent row spacing and branch alignment.
- Long-session echo-cancellation checks support thirty-minute captures.`;

const generatedNotes = [
  'feat(settings): add a quick filter that finds preferences across every settings section',
  'fix(ui): use one compact notice shape for main-window banners and toasts',
  'fix(settings): keep the selected destination visible while resizing the settings window',
  'perf(home): make the first dashboard render faster when there is a large local history',
  'fix(update): return focus to the update indicator after closing the download sheet',
  'feat(history): add a keyboard shortcut to move between matching search results',
  'fix(shortcuts): keep modifier key labels aligned when a shortcut uses more than one key',
  'chore: update the desktop app dependencies',
  'Settings: Label-first rows keep switches and descriptions aligned in narrow windows',
  'fix(menu): keep the selected item in view when reopening a long command menu',
  'perf(settings): reuse preference rows when switching between sections in the sidebar',
  'fix(about): keep the version and build number on separate lines at larger text sizes',
  'ci: reuse the browser cache across visual test jobs',
  'fix(history): restore the scroll position when returning from an item to the list',
  'feat(export): add a preview of the filename before writing a local export to disk',
  'fix(window): restore the previous window size when leaving the compact layout',
  'test: exercise the shortcut editor with duplicate key bindings',
  'perf(search): shorten the delay before showing matches from a large local library',
  'fix(appearance): refresh the command palette when the system appearance changes',
  'Home: Use clearer labels for actions that open a new view from the dashboard',
].map((title, index) => `* ${title} by @example-user in https://github.com/example-owner/murmur-app/pull/${1364 + index}`);
const generatedUpdateNotes = [
  `## What's Changed`,
  '### Other Changes',
  ...generatedNotes,
  '',
  '## New Contributors',
  '* @example-user made their first contribution in https://github.com/example-owner/murmur-app/pull/1364',
  '',
  '**Full Changelog**: https://github.com/example-owner/murmur-app/compare/v0.73.0...v0.74.0',
].join('\n');

const olderNotes = `## What's Changed

### Other Changes

- Refine the local controls.
- Improve the activity view.

**Full Changelog**: https://example.com/releases/v0.63.3`;
const latestNotes = `## What's Changed

### Other Changes

- Improve the update flow.
- Polish the Home layout.

**Full Changelog**: https://example.com/releases/v0.63.4`;
const cumulativeNotes = getUpdateReleaseNotes({ release_history: [
  { version: '0.63.3', notes: olderNotes },
] }, '0.63.2', '0.63.4', latestNotes);

// A long meeting for the windowed transcript: `lines`, `long` (uneven and
// unbroken text), `echo`, `audio`, `windowed`.
const longMeeting = requestedState === 'meetings-review-long';
const longMeetingAudio = longMeeting && query.has('audio');
const LONG_MEETING_WORDS = 'the launch checklist needs another look before we ship this build to everyone on friday and I want a week of data first so please confirm the export formats'.split(' ');
const longMeetingText = (index: number, count: number) => Array.from({ length: count }, (_, word) => LONG_MEETING_WORDS[(index * 7 + word * 5) % LONG_MEETING_WORDS.length]).join(' ');
const longMeetingLine = (index: number) => ({
  id: index + 1, sessionId: 'meeting-fixture', speaker: Math.floor(index / 3) % 2 ? 'them' : 'me', remoteSpeakerId: null, sequence: index,
  startMs: index * 4_300, endMs: index * 4_300 + 4_000, status: 'final',
  text: query.has('long') && index % 9 === 4 ? 'x'.repeat(200 + (index * 37) % 900)
    : longMeetingText(index, query.has('long') ? 1 + (index * 7) % 60 : 9 + (index * 5) % 13),
  audioAvailable: longMeetingAudio, errorCode: null,
  echoOfSegmentId: query.has('echo') && index % 11 === 5 ? index : null,
});

const meetingFixture = {
  session: {
    title: requestedState === 'meetings-review-audio' ? 'Synthetic retained-audio review' : null,
    titleSource: requestedState === 'meetings-review-audio' ? 'manual' : null,
    attendees: [],
    id: 'meeting-fixture', startedAtMs: Date.UTC(2026, 7, 31, 14, 30), endedAtMs: Date.UTC(2026, 7, 31, 14, 48),
    status: 'complete', modelName: 'base.en', language: 'en', smartPunctuation: true,
    retainAudio: requestedState === 'meetings-review-audio' || longMeetingAudio, durationMs: 1_080_000, segmentCount: longSpeakerLabels ? 3 : 2,
    preview: 'We agreed to ship the local review workspace.', errorCode: null,
  },
  segments: longMeeting ? Array.from({ length: Number(query.get('lines') ?? 1_200) }, (_, index) => longMeetingLine(index)) : longSpeakerLabels ? [
    { id: 101, sessionId: 'meeting-fixture', speaker: 'me', remoteSpeakerId: null, sequence: 0, startMs: 12_000, endMs: 18_000, status: 'final', text: 'The compact speaker column stays aligned across the transcript.', audioAvailable: false, errorCode: null },
    { id: 102, sessionId: 'meeting-fixture', speaker: 'them', remoteSpeakerId: 1, sequence: 0, startMs: 27_000, endMs: 35_000, status: 'final', text: 'A medium speaker label shares that same text start.', audioAvailable: false, errorCode: null },
    { id: 103, sessionId: 'meeting-fixture', speaker: 'them', remoteSpeakerId: null, sequence: 1, startMs: 42_000, endMs: 51_000, status: 'final', text: 'A deliberately long label wraps without clipping or moving this text column.', audioAvailable: false, errorCode: null },
  ] : [
    { id: 101, sessionId: 'meeting-fixture', speaker: 'me', remoteSpeakerId: null, sequence: 0, startMs: 12_000, endMs: 18_000, status: 'final', text: 'We agreed to ship the local review workspace.', audioAvailable: requestedState === 'meetings-review-audio', errorCode: null },
    { id: 102, sessionId: 'meeting-fixture', speaker: 'them', remoteSpeakerId: null, sequence: 0, startMs: 27_000, endMs: 35_000, status: 'final', text: 'I will verify the export formats and source links.', audioAvailable: requestedState === 'meetings-review-audio', errorCode: null },
  ],
  labels: longSpeakerLabels ? { me: 'Me', them: 'Alexandria Perseverance the Second' } : { me: 'George', them: 'Alex' },
  remoteSpeakers: longSpeakerLabels ? [{ speakerId: 1, label: 'Alexandria' }] : [],
  generated: requestedState === 'meetings-review-audio' ? null : { revision: 2, document: { schema: 'murmur.meeting-review.v1', summary: { key: 'summary', text: 'The team agreed to ship and verify the local review workspace.', sourceSegmentIds: [101, 102] }, decisions: [{ key: 'decision:0', text: 'Ship the review workspace locally.', sourceSegmentIds: [101] }], actionItems: [{ key: 'action:0', text: 'Verify export formats and source links.', owner: 'Alex', dueDate: null, sourceSegmentIds: [102] }], openQuestions: [] } },
  review: requestedState === 'meetings-review-audio' ? null : { revision: 1, basedOnGeneratedRevision: 1, document: { schema: 'murmur.meeting-review.v1', summary: { key: 'summary', text: 'The meeting review is ready for final verification.', sourceSegmentIds: [101, 102] }, decisions: [{ key: 'decision:0', text: 'Keep all review data local.', sourceSegmentIds: [101] }], actionItems: [{ key: 'action:0', text: 'Verify every export format.', owner: 'Alex', dueDate: null, sourceSegmentIds: [102] }], openQuestions: [] } },
  activeDocument: requestedState === 'meetings-review-audio' ? null : { schema: 'murmur.meeting-review.v1', summary: { key: 'summary', text: 'The meeting review is ready for final verification.', sourceSegmentIds: [101, 102] }, decisions: [{ key: 'decision:0', text: 'Keep all review data local.', sourceSegmentIds: [101] }], actionItems: [{ key: 'action:0', text: 'Verify every export format.', owner: 'Alex', dueDate: null, sourceSegmentIds: [102] }], openQuestions: [] },
  activeOrigin: requestedState === 'meetings-review-audio' ? null : 'reviewed',
};

// A realistic backlog: many sessions across weeks, mostly untitled, with a long
// retained-audio transcript and no review yet.
const meetingCapturePhase = requestedState === 'meetings-recording' ? 'recording' : requestedState === 'meetings-stopping' ? 'stopping' : requestedState === 'meetings-finishing' ? 'processing' : 'idle';
const meetingCapturing = meetingCapturePhase !== 'idle';
const meetingRecording = meetingCapturePhase === 'recording';
const meetingDenied = requestedState === 'meetings-permission-denied';
const meetingMenu = requestedState === 'meetings-export-menu' ? 'export-menu' : requestedState === 'meetings-more-menu' ? 'more-menu' : query.get('proposal');
const manyMeetings = ['meetings-almanac', 'meetings-many', 'meetings-recording', 'meetings-stopping', 'meetings-finishing', 'meetings-permission-denied', 'meetings-export-menu', 'meetings-more-menu'].includes(requestedState);
const manyMeetingLines = [
  'Thanks for jumping on. I wanted to walk through the launch checklist before Friday.',
  'Sounds good. I pulled the latest numbers this morning, so we can start there.',
  'The onboarding drop-off is still mostly at the microphone permission step.',
  'Right, and the new copy should help, but I want to see a week of data first.',
  'Can we also confirm the export formats work with the calendar names?',
  'I tested Markdown and plain text. Captions still need a pass.',
  'Okay. Let us put captions on the list for next sprint then.',
  'One more thing: the notetaker list gets hard to scan once there are a lot of meetings.',
  'Agreed. Grouping by day would already help a lot.',
  'I will draft something and share it by Thursday.',
  'Perfect. Anything else before we wrap?',
  'No, I think that covers it. Thanks everyone.',
];
// Who says each line: people often speak two lines in a row, which the transcript reads as one paragraph.
const manyMeetingSpeakers = ['me', 'them', 'them', 'me', 'me', 'them', 'me', 'me', 'them', 'them', 'me', 'them'] as const;
const manyMeetingSessions: MeetingSession[] = Array.from({ length: 14 }, (_, index) => {
  const startedAtMs = requestedState === 'meetings-almanac'
    ? new Date(2026, 8, 4, 18 - index, 0).getTime()
    : Date.UTC(2026, 8, 4, 18, 0) - index * 19 * 60 * 60 * 1000;
  const titles: Record<number, string> = { 1: 'Launch checklist sync', 4: 'Design review', 9: 'Weekly planning' };
  return {
    id: `meeting-${index}`,
    title: titles[index] ?? null,
    titleSource: titles[index] ? 'manual' : null,
    attendees: [],
    startedAtMs,
    endedAtMs: startedAtMs + (12 + index * 3) * 60_000,
    status: index === 6 ? 'interrupted' : 'complete',
    modelName: 'base.en', language: 'en', smartPunctuation: true,
    retainAudio: index % 3 === 0,
    durationMs: (12 + index * 3) * 60_000,
    segmentCount: 40 + index * 23,
    preview: manyMeetingLines[index % manyMeetingLines.length],
    errorCode: null,
  };
});
if (meetingCapturing) manyMeetingSessions.unshift({
  ...manyMeetingSessions[0], id: 'meeting-live', startedAtMs: Date.now(), endedAtMs: null,
  status: 'active', durationMs: 272_000, segmentCount: 3,
});
const manyMeetingDetail = (id: string) => {
  const session = manyMeetingSessions.find((candidate) => candidate.id === id) ?? manyMeetingSessions[0];
  return {
    session,
    segments: (session.status === 'active' ? manyMeetingLines.slice(0, 3) : manyMeetingLines).map((text, index) => ({
      id: 500 + index, sessionId: session.id, speaker: manyMeetingSpeakers[index], remoteSpeakerId: null,
      sequence: index, startMs: 4_000 + index * 21_000, endMs: 4_000 + index * 21_000 + 15_000,
      status: 'final', text, audioAvailable: session.retainAudio, errorCode: null,
    })),
    labels: { me: 'Me', them: 'Them' },
    remoteSpeakers: [],
    generated: null,
    review: null,
    activeDocument: null,
    activeOrigin: null,
  };
};

let fixtureDownloadDone: (() => void) | null = null;
const fixturePermissionGrants = new Set<string>();

let fixtureMeetingTrashEmpty = false;
let fixtureMeetingActive = true;
let fixtureMeetingDeletedAt: number | null = null;

// Every banner and toast in the main window, one state per `banner` value.
const bannerFixture = requestedState === 'banners' ? (query.get('banner') ?? 'error') : null;
const bannerPermission = bannerFixture?.startsWith('permission-') || bannerFixture === 'restart-pending'
  ? bannerFixture : null;
const fixtureFileQueues: Record<string, QueueItem[]> = {
  'file-transcribing': [{ id: 'f1', path: '/tmp/Weekly sync.m4a', name: 'Weekly sync.m4a', status: 'transcribing' }],
  'file-stack': [
    { id: 'f1', path: '/tmp/Interview.mp3', name: 'Interview.mp3', status: 'error', error: 'This file has no audio track.' },
    { id: 'f2', path: '/tmp/Lecture notes.wav', name: 'Lecture notes.wav', status: 'done' },
    { id: 'f3', path: '/tmp/Weekly sync.m4a', name: 'Weekly sync.m4a', status: 'transcribing' },
    { id: 'f4', path: '/tmp/Standup.mov', name: 'Standup.mov', status: 'queued' },
  ],
};

if (bannerPermission === 'restart-pending') window.setTimeout(() => void emit('permission-relaunch-scheduled', null), 200);

mockIPC((command, payload) => {
  if (bannerPermission) {
    if (command === 'check_microphone_permission_status') return bannerPermission === 'permission-microphone' || bannerPermission === 'permission-both' ? 'denied' : 'granted';
    if (command === 'check_accessibility_permission') return !(bannerPermission === 'permission-accessibility' || bannerPermission === 'permission-both');
    if (command === 'check_accessibility_restart_needed') return bannerPermission === 'permission-restart';
    if (command === 'get_system_audio_permission_status') return bannerPermission === 'permission-system-audio' ? 'denied' : 'granted';
  }
  // #850 regression states use synthetic captures and record only invoked IDs.
  if (requestedState === 'copy-diagnostics') {
    const replacement = document.documentElement.hasAttribute('data-copy-replace-captures');
    const capture = { captureId: replacement ? 'capture-two' : 'capture-one', recordingId: replacement ? 42 : 41,
      capturedAtMs: 1_788_552_000_000, expiresAtMs: 1_789_156_800_000, outcome: 'success', hasContent: true };
    if (command === 'get_dictation_diagnostic_capture_status') return { state: 'unarmed' };
    if (command === 'list_dictation_diagnostic_captures') {
      if (document.documentElement.hasAttribute('data-copy-delay-refresh')) {
        document.documentElement.setAttribute('data-copy-refresh-waiting', 'true');
        return new Promise(resolve => window.addEventListener('copy-release-refresh', () => {
          document.documentElement.removeAttribute('data-copy-refresh-waiting');
          document.documentElement.setAttribute('data-copy-listed-capture', capture.captureId);
          resolve([capture]);
        }, { once: true }));
      }
      document.documentElement.setAttribute('data-copy-listed-capture', capture.captureId);
      return [capture];
    }
    if (command === 'get_dictation_diagnostic_capture') return { ...capture, schemaVersion: 1, result: { kind: 'noContent', outcome: 'cancelled', errorCode: 'cancelled' } };
    if (command === 'delete_dictation_diagnostic_capture') {
      document.documentElement.setAttribute('data-copy-deleted-capture', String((payload as { captureId: string }).captureId));
      return;
    }
  }
  // Deterministic native-boundary fixtures; the real picker owns all UI states.
  if ((requestedState === 'first-run-model' || requestedState === 'first-run-onboarding') && command === 'get_model_hardware_guidance') return {
    schemaVersion: 1, chip: 'Apple M4', chipTier: 'currentAppleSilicon', physicalMemoryGib: 24,
    modelMemoryBudgetMib: 8192, recommendedModel: 'parakeet-tdt-0.6b-v3-coreml', warnedModels: [],
  };
  if ((requestedState === 'first-run-model' || requestedState === 'first-run-onboarding') && query.has('download')) {
    if (command === 'download_model') {
      if (query.get('download') === 'failed') throw 'The speech model could not be downloaded.';
      const { modelName, requestId } = (payload ?? {}) as { modelName: string; requestId: string };
      window.setTimeout(() => void emit('download-progress', {
        modelName, requestId, attemptId: 1, received: 197.4 * 1024 * 1024, total: 470 * 1024 * 1024,
        phase: query.get('download') === 'indeterminate' ? 'initializing' : 'downloading',
      }), 80);
      return new Promise<void>((resolve) => { fixtureDownloadDone = resolve; });
    }
    if (command === 'cancel_model_download') { fixtureDownloadDone?.(); fixtureDownloadDone = null; return; }
  }
  if (requestedState === 'first-run-onboarding' && query.has('permission')) {
    const permission = query.get('permission');
    if (command === 'check_microphone_permission_status') return fixturePermissionGrants.has('microphone') ? 'granted' : permission;
    if (command === 'check_accessibility_permission') return fixturePermissionGrants.has('accessibility') || permission === 'granted';
    if (command === 'get_system_audio_permission_status') return fixturePermissionGrants.has('systemAudio') || permission === 'granted' ? 'granted' : permission === 'denied' ? 'denied' : 'unknown';
    if (command === 'get_calendar_permission_status') return fixturePermissionGrants.has('calendar') || permission === 'granted' ? 'granted' : permission === 'denied' ? 'denied' : 'notDetermined';
    const requestedPermission = {
      request_microphone_access: 'microphone', request_accessibility_permission: 'accessibility',
      request_system_audio_permission: 'systemAudio', request_calendar_permission: 'calendar',
    }[command];
    if (requestedPermission) {
      fixturePermissionGrants.add(requestedPermission);
      return command === 'request_system_audio_permission' ? { permission: 'granted', needsRelaunch: false } : 'granted';
    }
  }
  if ((requestedState === 'copy-onboarding' || requestedState === 'first-run-model')
    && command === 'download_model' && query.get('downloading') === 'true') {
    const { modelName, requestId } = (payload ?? {}) as { modelName: string; requestId?: string };
    const total = 470_000_000;
    let received = 0;
    window.setInterval(() => {
      received = Math.min(total, received + 23_500_000);
      void emit('download-progress', { modelName, requestId, attemptId: 1, received, total, phase: 'downloading', repeatedRepair: false });
    }, 120);
    return new Promise(() => {});
  }
  if (requestedState === 'copy-onboarding') {
    const permission = query.get('permission') ?? 'unknown';
    if (command === 'get_model_runtime_catalog' && query.get('installed') === 'true') return [{ modelName: fixtureSettings.model, installState: 'installed' }];
    if (command === 'check_microphone_permission_status') return permission;
    if (command === 'check_accessibility_permission') return permission === 'loading' ? new Promise(() => {}) : permission === 'granted';
    if (command === 'get_system_audio_permission_status') return permission === 'granted' || permission === 'denied' ? permission : 'unknown';
    if (command === 'get_calendar_permission_status') return permission === 'unknown' || permission === 'loading' ? 'notDetermined' : permission;
    if (command === 'request_system_audio_permission' || command === 'request_calendar_permission') return new Promise(() => {});
  }
  if (trashFixture) {
    if (command === 'check_specific_model_exists') return true;
    if (command === 'get_model_runtime_catalog') return [{
      generation: 1, modelName: fixtureSettings.model, label: 'Whisper Base', size: '142 MB',
      backend: 'whisper', accelerator: 'cpu', supportedPlatforms: ['macos'], supported: true,
      unavailableReason: null, installState: 'installed', lifecycleState: 'unloaded', failurePresent: false,
      capabilities: { partialResults: false, initialPrompts: true, multilingual: false, translation: false,
        timestamps: true, confidence: false, punctuationControl: false },
    }];
    if (command === 'configure_dictation') return { status: 'success', state: 'idle', message: '' };
    if (command === 'check_microphone_permission_status') return 'granted';
    if (command === 'check_accessibility_permission') return true;
    if (command === 'list_meetings') return {
      sessions: fixtureMeetingActive ? [meetingFixture.session] : [],
      total: fixtureMeetingActive ? 1 : 0, searchMatches: {}, offset: 0, limit: 50,
    };
    if (command === 'delete_meeting') {
      fixtureMeetingActive = false;
      fixtureMeetingDeletedAt = Date.now();
      return;
    }
    if (command === 'list_meeting_trash') return [
      ...(!fixtureMeetingTrashEmpty ? [{
        id: 'trashed-fixture', title: 'Synthetic trashed meeting', startedAtMs: Date.now() - 3 * 86_400_000,
        deletedAtMs: Date.now() - 86_400_000, preview: '',
      }] : []),
      ...(fixtureMeetingDeletedAt !== null ? [{
        id: meetingFixture.session.id, title: meetingFixture.session.title,
        startedAtMs: meetingFixture.session.startedAtMs, deletedAtMs: fixtureMeetingDeletedAt, preview: meetingFixture.session.preview,
      }] : []),
    ];
    if (command === 'empty_meeting_trash') {
      fixtureMeetingTrashEmpty = true;
      fixtureMeetingDeletedAt = null;
      return;
    }
    if (command === 'delete_trashed_meeting' || command === 'restore_trashed_meeting') {
      const { id } = payload as { id: string };
      if (id === meetingFixture.session.id) {
        fixtureMeetingDeletedAt = null;
        fixtureMeetingActive = command === 'restore_trashed_meeting';
      } else fixtureMeetingTrashEmpty = true;
      return;
    }
  }
  if (manyMeetings) {
    if (command === 'get_system_audio_permission_status') return meetingDenied ? 'denied' : meetingCapturing ? 'granted' : 'unknown';
    if (command === 'list_meetings') {
      return { sessions: manyMeetingSessions, searchMatches: {}, total: manyMeetingSessions.length, offset: 0, limit: 50 };
    }
    if (command === 'get_meeting') {
      const id = payload && typeof payload === 'object' && 'id' in payload ? String(payload.id) : 'meeting-0';
      return manyMeetingDetail(id);
    }
    if (command === 'save_meeting_review') {
      const request = payload && typeof payload === 'object' && 'request' in payload ? payload.request as { sessionId?: string } : null;
      return manyMeetingDetail(request?.sessionId ?? 'meeting-0');
    }
    if (command === 'get_meeting_audio_manifest') {
      if (meetingCapturing) return { kind: 'unavailable', reason: 'notFinished' };
      return {
        kind: 'available', sessionId: 'meeting-0', durationMs: 12 * 60_000,
        chunks: [{ segmentId: 500, channel: 'me', startMs: 4_000, endMs: 19_000 }], nextCursor: null,
      };
    }
  }
  if (requestedState === 'update-flow') {
    if (command === 'plugin:app|version') return '0.44.1';
    if (command === 'get_update_install_environment') return { appTranslocated: false };
    if (command === 'plugin:updater|check') {
      return { rid: 1, currentVersion: '0.44.1', version: '0.44.2', body: shortUpdateNotes, rawJson: {} };
    }
    if (command === 'plugin:updater|download') {
      const channel = payload && 'onEvent' in payload ? payload.onEvent : null;
      if (!(channel instanceof Channel)) throw new Error('Missing updater progress channel');
      channel.onmessage({ event: 'Started', data: { contentLength: 100 } });
      channel.onmessage({ event: 'Progress', data: { chunkLength: 65 } });
      return new Promise<number>((resolve) => setTimeout(() => {
        channel.onmessage({ event: 'Finished' });
        resolve(2);
      }, 1500));
    }
    if (command === 'plugin:updater|install' || command === 'plugin:process|restart') {
      const key = command === 'plugin:updater|install' ? 'data-update-installs' : 'data-update-restarts';
      document.documentElement.setAttribute(key, String(Number(document.documentElement.getAttribute(key) ?? 0) + 1));
      return;
    }
  }
  if (command === 'configure_smart_auto_probe' || command === 'retry_smart_auto_probe') return 1;
  if (command === 'preview_vocabulary_aliases') return (payload as { text: string }).text;
  if (command === 'get_meeting_status') {
    return {
      phase: meetingCapturePhase,
      generation: meetingCapturing ? 1 : 0,
      sessionId: meetingCapturing ? 'meeting-live' : null,
      elapsedMs: meetingCapturing ? 272_000 : 0,
      chunksCommitted: 0,
      microphoneActive: meetingRecording,
      systemAudioActive: meetingRecording,
      echoCancellation: query.get('echo') === 'bypassed' ? { state: 'bypassed' } : { state: 'off' },
      errorCode: null,
    };
  }
  if (command === 'get_system_audio_permission_status') return 'granted';
  if (command === 'get_calendar_permission_status') return query.get('calendar') === 'denied' ? 'denied' : 'granted';
  if (command === 'delete_meeting' && manyMeetings) {
    document.documentElement.dataset.meetingDeletions = String(Number(document.documentElement.dataset.meetingDeletions ?? 0) + 1);
    return;
  }
  if (command === 'get_meeting_calendar_events' && query.get('calendar') === 'empty') {
    return new Promise((resolve) => setTimeout(() => resolve([]), Math.min(2000, Number(query.get('calendarDelay') ?? 0))));
  }
  if (command === 'get_meeting_calendar_events') return [
    { selectionToken: 'first-event', title: 'Orion planning', attendees: ['Alex Example', 'Casey Example'], startMs: Date.UTC(2026, 7, 31, 14), endMs: Date.UTC(2026, 7, 31, 15) },
    { selectionToken: 'second-event', title: 'Design review', attendees: ['Jordan Example'], startMs: Date.UTC(2026, 7, 31, 14, 30), endMs: Date.UTC(2026, 7, 31, 15, 30) },
  ];

  if (command === 'list_meetings') {
    return requestedState === 'meetings-empty'
      ? { sessions: [], searchMatches: {}, total: 0, offset: 0, limit: 50 }
      : { sessions: [meetingFixture.session], searchMatches: {}, total: 1, offset: 0, limit: 50 };
  }
  if (command === 'get_meeting') return meetingFixture;
  if (command === 'cancel_audio_initialization') document.documentElement.dataset.audioCancelled = 'true';
  if (command === 'get_meeting_audio_capture_busy') return query.has('dockStandby');
  if (command === 'get_meeting_audio_manifest' && query.get('audio') === 'error') throw new Error('Retained meeting audio could not be loaded.');
  if (command === 'get_meeting_audio_manifest') return requestedState === 'meetings-review-audio' || longMeetingAudio
    ? {
      kind: 'available',
      sessionId: 'meeting-fixture',
      durationMs: 1_080_000,
      chunks: [{ segmentId: 101, channel: 'me', startMs: 12_000, endMs: 18_000 }],
      nextCursor: null,
    }
    : { kind: 'unavailable', reason: 'notRetained' };
  if (command === 'get_meeting_review_export') return '# Meeting review\n';
  if (command === 'save_meeting_review' && longMeeting) {
    meetingFixture.labels = (payload as { request: { labels: typeof meetingFixture.labels } }).request.labels;
    return { ...meetingFixture };
  }
  if (command === 'save_meeting_review' || command === 'restore_meeting_review_from_generated') return meetingFixture;
  if (command === 'save_meeting_review_export') return 20;
  if (command === 'get_meeting_bundle_preview') return { audioSegments: 1, audioBytes: 192_044, unavailableSegments: 0, maxAudioBytes: 2_147_483_648 };
  if (command === 'save_meeting_bundle_export') return { bytes: 192_900, includedSegments: 1, omittedSegments: 0 };
  if (command === 'get_microphone_preview_status') {
    return {
      previewId: null,
      state: 'idle',
      stillConnecting: false,
      errorKind: null,
      message: null,
    };
  }
  if (command === 'start_microphone_preview') {
    return {
      previewId: 1,
      state: 'active',
      stillConnecting: false,
      errorKind: null,
      message: null,
    };
  }
  if (command === 'stop_microphone_preview') {
    return {
      previewId: null,
      state: 'idle',
      stillConnecting: false,
      errorKind: null,
      message: null,
    };
  }
  if (command === 'cancel_microphone_preview') return false;
  if (command === 'get_smart_auto_microphone_status') {
    if (requestedState === 'settings-smart-auto-empty') {
      return { state: 'blocked', message: 'No included microphone has recent signal.' };
    }
    const smartAuto = payload && 'smartAuto' in payload ? payload.smartAuto : null;
    const requireRecentSignal = smartAuto && typeof smartAuto === 'object' && 'requireRecentSignal' in smartAuto
      ? smartAuto.requireRecentSignal
      : null;
    if (requireRecentSignal === true) {
      return { state: 'ready', deviceId: 'fixture-built-in', reason: 'preferred_approved', validForMs: 90_000 };
    }
    if (requireRecentSignal === false) {
      return { state: 'ready', deviceId: 'fixture-built-in', reason: 'preferred_approved', validForMs: null };
    }
    return { state: 'blocked', message: 'Smart Auto fixture received an invalid request.' };
  }
  if (command === 'smart_turn_model_status') return { state: query.get('smartTurn') === 'ready' ? 'ready' : 'notDownloaded', sizeBytes: 9_100_000 };
  if (command === 'get_audio_input_inventory') {
    return {
      schemaVersion: 2,
      revision: 1,
      status: 'available',
      devices: [
        { id: 'fixture-built-in', name: 'MacBook Pro Microphone', kind: 'builtIn', connected: true, hasInput: true },
        { id: 'fixture-anker', name: 'Anker USB Microphone', kind: 'external', connected: true, hasInput: true },
        ...(requestedState.startsWith('settings-smart-auto')
          ? [{ id: 'fixture-desk', name: 'Desk Microphone', kind: 'external', connected: false, hasInput: true }]
          : []),
      ],
      defaultInputId: 'fixture-built-in',
      lidState: 'open',
      errorCode: null,
    };
  }
  if (requestedState === 'settings-folding' && query.get('runtime') === 'failed') {
    if (command === 'get_model_hardware_guidance') return {
      schemaVersion: 1, chip: 'Apple M5 Pro', chipTier: 'currentAppleSilicon', physicalMemoryGib: 48,
      modelMemoryBudgetMib: 8192, recommendedModel: 'parakeet-tdt-0.6b-v3-coreml', warnedModels: [],
    };
    if (command === 'get_model_runtime_catalog') {
      const capabilities = { partialResults: false, initialPrompts: false, multilingual: false, translation: false,
        timestamps: false, confidence: false, punctuationControl: false };
      const row = (modelName: string, label: string, size: string, extra: Record<string, unknown> = {}) => ({
        generation: 1, modelName, label, size, backend: 'whisper', accelerator: 'Metal GPU', capabilities,
        supportedPlatforms: ['macos'], supported: true, unavailableReason: null,
        installState: 'notInstalled', lifecycleState: 'unloaded', failurePresent: false, ...extra,
      });
      return [
        row('parakeet-tdt-0.6b-v3-coreml', 'Parakeet Core ML', '~470 MB', { backend: 'coreml', accelerator: 'Apple Neural Engine', lifecycleState: 'failed', failurePresent: true, cacheIncomplete: true }),
        row('whisper-tiny.en', 'Whisper Tiny (English)', '~75 MB'),
        row('whisper-base.en', 'Whisper Base (English)', '~150 MB', { installState: 'installed' }),
      ];
    }
  }
  if (command === 'get_model_runtime_catalog' || command.startsWith('list_')) return [];

  if (command.includes('version')) return '0.27.0';
  return null;
}, { shouldMockEvents: true });

const fixtureToday = new Date();

function fixtureTimestamp(dayOffset: number, hour: number, minute: number): number {
  return new Date(
    fixtureToday.getFullYear(),
    fixtureToday.getMonth(),
    fixtureToday.getDate() + dayOffset,
    hour,
    minute,
  ).getTime();
}

const entries: HistoryEntry[] = [
  ...Array.from({ length: 14 }, (_, index): HistoryEntry => {
    const dayOffset = index - 13;
    const daysAgo = Math.abs(dayOffset);
    const source = index % 5 === 0 ? 'file' : 'recording';
    return {
      schemaVersion: 2,
      id: `activity-${index}`,
      text: dayOffset === 0
        ? 'History owns the window, with the newest work close at hand and older notes one scroll away.'
        : `Local fixture dictation from ${daysAgo} ${daysAgo === 1 ? 'day' : 'days'} ago keeps the activity view tied to real transcript timestamps.`,
      timestamp: fixtureTimestamp(dayOffset, 9 + (index % 4), 5 + index),
      duration: 6 + index,
      source,
      ...(source === 'file' ? { sourceName: `local-note-${index + 1}.wav` } : {}),
      ...(dayOffset === 0 && requestedState === 'home-history-changes' ? {
        rawText: 'um so history owns the window with the newest work close at hand and older notes one scroll away',
        recording: {
          recordingId: 41,
          modelId: 'parakeet-v3',
          profileId: null,
          stages: [
            { stage: 'cleanup', outcome: 'applied' as const, changed: true },
            { stage: 'smart_correction', outcome: 'applied' as const, changed: false },
          ],
        },
      } : {}),
      ...(requestedState === 'home-history-profile' && source === 'recording' && index % 3 !== 2 ? {
        recording: {
          recordingId: 60 + index,
          modelId: 'parakeet-v3',
          profileId: dayOffset === 0
            ? 'Work notes for the quarterly planning review and launch checklist'
            : index % 2 === 0 ? 'Slack' : 'Code editor',
          stages: [],
        },
      } : {}),
    };
  }),
  {
    schemaVersion: 2,
    id: 'file',
    text: 'Imported audio uses the same spacing rhythm without taking over the workspace.',
    timestamp: fixtureTimestamp(0, 14, 47),
    duration: 38,
    source: 'file',
    sourceName: 'design-review.wav',
  },
  {
    schemaVersion: 2,
    id: 'newest',
    text: 'The compact transcript keeps its metadata aligned and its actions quiet.',
    timestamp: fixtureTimestamp(0, 15, 26),
    duration: 8,
    source: 'recording',
    ...(requestedState === 'home-history-profile' ? {
      pinned: true,
      recording: { recordingId: 80, modelId: 'parakeet-v3', profileId: 'Slack', stages: [] },
    } : {}),
  },
];

const shortcutFixtureEnabled = requestedState === 'settings-shortcuts';
// `lidKeys=1` turns on lid-closed keys; `lid=open|closed` is what macOS reports.
const fixtureLidKeys = query.get('lidKeys') === '1';
const fixtureLid: LidState = query.get('lid') === 'open' || query.get('lid') === 'closed' ? query.get('lid') as LidState : 'unknown';
const fixturePasteLastShortcut: Settings['pasteLastShortcut'] = shortcutFixtureEnabled ? 'alt+cmd+v' : fixtureLidKeys ? 'shift+cmd+v' : null;

const fixtureRecordingMode = (['hold_down', 'double_tap', 'both'] as const)
  .find((mode) => mode === query.get('trigger')) ?? DEFAULT_SETTINGS.recordingMode;
const fixtureTriggerKey = (['fn', 'shift_l', 'alt_l', 'ctrl_r'] as const)
  .find((key) => key === query.get('key')) ?? DEFAULT_SETTINGS.doubleTapKey;

const fixtureSettings = {
  ...DEFAULT_SETTINGS,
  recordingMode: fixtureRecordingMode,
  doubleTapKey: fixtureLidKeys ? 'fn' : fixtureTriggerKey,
  lidClosedKeyEnabled: fixtureLidKeys,
  historyShowRecognition: requestedState === 'home-history-changes',
  historyShowProfile: requestedState === 'home-history-profile',
  smartAutoMicrophoneEnabled: requestedState.startsWith('settings-smart-auto'),
  smartAutoProbeEnabled: requestedState === 'settings-smart-auto',
  smartAutoApprovedDeviceIds: requestedState === 'settings-smart-auto' || requestedState === 'settings-smart-auto-no-probes'
    ? ['fixture-built-in', 'fixture-anker', 'fixture-desk']
    : [],
  smartAutoPreferredDeviceIds: requestedState === 'settings-smart-auto' || requestedState === 'settings-smart-auto-no-probes'
    ? ['fixture-built-in']
    : [],
  pasteLastShortcut: fixturePasteLastShortcut,
  vocabularySuggestions: fixtureVocabularySuggestions,
  dailyWordGoal: requestedState === 'insights-goal' ? 1000 : requestedState === 'insights-goal-met' ? 500 : 0,
  showPersonalBests: requestedState === 'insights-bests',
  showDictationHours: requestedState === 'insights-hours' || requestedState === 'insights-hours-empty',
  showPaceTrend: requestedState === 'insights-pace' || requestedState === 'insights-pace-empty',
  vocabularyEntries: [{
    id: 'fixture-term',
    written: 'Murmur',
    aliases: ['murmur app'],
    enabled: true,
    scope: { kind: 'global' as const },
  }],
  appProfiles: requestedState === 'settings-folding' && query.get('profile') === '1' ? [{
    bundleId: 'com.example.Fixture', label: 'Fixture editor', autoPasteOverride: null,
    cleanupOverride: null, smartFormattingOverride: null, cliFormattingOverride: null,
    writingStyle: null, ideContextEnabled: false, ideProjectRoots: ['/fixture/project'],
  }] : [],
};

const fixtureBuckets = Object.fromEntries(Array.from({ length: 7 }, (_, index) => {
  const date = new Date();
  date.setDate(date.getDate() - (6 - index));
  return [dayKey(date), {
    words: [420, 680, 310, 900, 560, 180, 760][index],
    recordings: [3, 5, 2, 7, 4, 1, 6][index],
    recordingSeconds: [180, 240, 160, 300, 220, 90, 260][index],
  }];
}));

// Explicit Insights states seed the production data path; no screenshot-time layer.
const fixtureStats = loadStats();
if (fixtureVocabularySuggestions) {
  // Synthetic transcripts for the opt-in Suggestions from history card.
  localStorage.setItem('dictation-history', JSON.stringify([
    'Ask Priya to review the GitHub branch before the Kubernetes rollout.',
    'Priya says the Kubernetes job needs the new GitHub token scope.',
    'Send the Zustand notes to Priya and the GitHub link to Mateo.',
    'Mateo wants Zustand in the onboarding prototype.',
  ].map((text, index) => ({ schemaVersion: 2, id: `suggestion-${index}`, text, timestamp: Date.UTC(2026, 10, 20 + index), duration: 6, source: 'recording', pinned: false }))));
}
// Synthetic spoken dictations spread over the day for the opt-in time-of-day card:
// a morning peak at 9 AM, a smaller afternoon rise and a few late entries.
const dictationHoursEntries: HistoryEntry[] = [
  [8, 3], [9, 7], [10, 4], [11, 2], [13, 2], [14, 3], [15, 5], [16, 2], [19, 2], [21, 1], [23, 1],
].flatMap(([hour, count]) => Array.from({ length: count }, (_, index): HistoryEntry => ({
  schemaVersion: 2,
  id: `hours-${hour}-${index}`,
  text: 'Synthetic fixture dictation for the time-of-day card.',
  timestamp: fixtureTimestamp(-index, hour, 10 + index),
  duration: 8,
  source: 'recording',
})));
const insightsEmpty = requestedState === 'insights-empty' || requestedState === 'insights-pace-empty';
if (requestedState === 'insights-pace') {
  // Synthetic weekly pace for the opt-in Pace trend card: one five-minute day per
  // earlier week, slowly speeding up, with one week left empty to show a gap.
  [118, 122, 121, 127, 0, 131, 134, 133, 139, 142, 146].forEach((wpm, index) => {
    if (wpm === 0) return;
    const date = new Date();
    date.setDate(date.getDate() - (80 - index * 7));
    fixtureBuckets[dayKey(date)] = { words: Math.round(wpm * 5), recordings: 3, recordingSeconds: 300 };
  });
}
if (requestedState === 'insights-gap') {
  const missingDay = Object.keys(fixtureBuckets)[3];
  fixtureBuckets[missingDay] = { words: 0, recordings: 0, recordingSeconds: 0 };
}
if (requestedState === 'insights-no-speed') {
  for (const bucket of Object.values(fixtureBuckets)) bucket.words = 0;
}
localStorage.setItem('dictation-stats', JSON.stringify({
  ...fixtureStats,
  totalWords: insightsEmpty ? 0 : 5168,
  totalRecordings: insightsEmpty ? 0 : 220,
  totalDurationSeconds: insightsEmpty ? 0 : 1640,
  wpmSamples: insightsEmpty ? [] : [184, 192, 189, 191],
  dailyBuckets: insightsEmpty ? {} : fixtureBuckets,
  activity: insightsEmpty ? sanitizeActivityStats({}) : {
    ...fixtureStats.activity,
    meetings: { count: 2, totalMinutes: 44, summariesGenerated: 1 },
    transforms: { runs: 4, approved: 3, undone: 0, byPresetName: {} },
  },
}));

function VisualFixture() {
  React.useLayoutEffect(() => {
    document.documentElement.classList.add('murmur-main-window');
    return () => document.documentElement.classList.remove('murmur-main-window');
  }, []);
  const settingsOpen = requestedState === 'settings-folding' || copyFixture || requestedState === 'settings'
    || requestedState === 'settings-general'
    || requestedState === 'settings-appearance'
    || requestedState === 'settings-shortcuts'
    || requestedState.startsWith('settings-smart-auto');
  const [historyTools, setHistoryTools] = React.useState<HTMLDivElement | null>(null);
  const meetings = useMeetings(fixtureSettings);
  const [historyEntries, setHistoryEntries] = React.useState(entries);
  // `home-done`: transcribing, then a new (synthetic) dictation lands and the
  // record button plays its check. `?land=<ms>` sets when it lands.
  const [homeStatus, setHomeStatus] = React.useState<DictationStatus>(requestedState === 'home-done' ? 'processing' : status);
  React.useEffect(() => {
    if (requestedState !== 'home-done') return;
    const timer = window.setTimeout(() => {
      setHistoryEntries((current) => [{ ...current[0], id: 'synthetic-landed', timestamp: Math.max(...current.map((entry) => entry.timestamp)) + 60_000 }, ...current]);
      setHomeStatus('idle');
    }, Number(query.get('land')) || 400);
    return () => window.clearTimeout(timer);
  }, []);
  const [settings, setSettings] = React.useState<Settings>(fixtureSettings);
  const [copyRequestReady, setCopyRequestReady] = React.useState(false);
  React.useEffect(() => { if (copyFixture) setCopyRequestReady(true); }, []);
  const [destination, setDestination] = React.useState<MainDestination>(
    requestedState.startsWith('insights') ? 'insights' : requestedState.startsWith('meetings-') ? 'meetings' : 'home',
  );

  React.useEffect(() => {
    if (requestedState.startsWith('meetings-review')) void meetings.select('meeting-fixture');
    if (manyMeetings && requestedState !== 'meetings-almanac') void meetings.select(meetingCapturing ? 'meeting-live' : 'meeting-0');
  }, [meetings.select]);

  const openedMeetingMenu = React.useRef(false);
  React.useEffect(() => {
    if (!meetings.detail || openedMeetingMenu.current || !['export-menu', 'more-menu'].includes(meetingMenu ?? '')) return;
    const frame = requestAnimationFrame(() => {
      const selector = meetingMenu === 'more-menu' ? '.meeting-more' : '.meeting-header-actions button[aria-haspopup="menu"]';
      document.querySelector<HTMLButtonElement>(selector)?.click();
      openedMeetingMenu.current = true;
    });
    return () => cancelAnimationFrame(frame);
  }, [meetings.detail]);

  if (requestedState === 'copy-diagnostics') return <main data-visual-ready="true" className="h-full overflow-auto bg-background text-on-surface">
    <h1 className="sr-only">Diagnostics</h1>
    {query.get('panel') === 'runs' ? <RunsView runs={[]} loading={false} error={null} cleared={false} clearing={false} clearError={null} onRetry={() => {}}
        onClear={async () => { document.documentElement.setAttribute('data-copy-cleared-runs', 'true'); }} onShowEvents={() => {}} />
      : <DictationDiagnosticsView />}
  </main>;

  if (requestedState === 'first-run-model') return <main className="main-first-run main-first-run-model">
    <ModelDownloader initialModel={fixtureSettings.model} onComplete={() => {}} />
  </main>;
  if (requestedState === 'first-run-onboarding' || requestedState === 'copy-onboarding') return <main className="main-first-run main-first-run-onboarding">
    <OnboardingFlow initialModel={fixtureSettings.model} recordingMode="both" triggerKey="shift_l" onComplete={() => {}} />
  </main>;

  return (
    <div
      data-appearance={appearance}
      data-theme-fixture={importedThemeFixture ?? 'sonic'}
      data-visual-ready="true"
      className="main-app-shell relative flex h-full min-h-0 w-full flex-col overflow-hidden bg-background text-on-surface"
    >
      <MainHeader
        navigation={{ active: destination, onNavigate: setDestination, toolsRef: setHistoryTools }}
        status={status}
        initialized
        recordingDuration={12}
        audioLevel={status === 'recording' ? 0.045 : 0}
        recordingMode={requestedState === 'update-recovering' ? 'both' : 'hold_down'}
        onRecord={() => {}}
        onStop={() => {}}
        onOpenSettings={() => {}}
        settingsOpen={settingsOpen}
        triggerKey="shift_l"
        mode={settingsOpen ? 'settings' : 'main'}
        showRecordControls={false}
        showStatusChip={destination !== 'home' && (destination !== 'meetings' || !['starting', 'recording', 'stopping', 'processing'].includes(meetings.status.phase))}
        updateIndicator={requestedState === 'home-update-check' ? (
          <UpdateIndicator status={{ phase: 'idle' }} onOpen={() => {}} onDownload={() => {}} onRestart={() => {}} onRetryCheck={() => {}} />
        ) : requestedState === 'update-recovering' ? (
          <UpdateIndicator
            status={{
              phase: 'available',
              version: 'v0.27.1',
              notes: '',
              isForced: false,
            }}
            onDownload={() => {}}
            onRestart={() => {}}
            onOpen={() => {}}
            onRetryCheck={() => {}}
          />
        ) : bannerFixture?.startsWith('update-') ? (
          <UpdateIndicator
            status={bannerFixture === 'update-ready' ? { phase: 'ready', version: '0.44.2', isForced: false }
              : bannerFixture === 'update-downloading' ? { phase: 'downloading', version: '0.44.2', progress: 65 }
              : bannerFixture === 'update-error' ? { phase: 'error', stage: 'check', message: 'offline', isForced: false }
              : { phase: 'available', version: '0.44.2', notes: '', isForced: false }}
            onOpen={() => {}} onDownload={() => {}} onRestart={() => {}} onRetryCheck={() => {}}
          />
        ) : undefined}
      />
      {bannerPermission && <PermissionsBanner />}
      {settingsOpen ? (
        <SettingsPanel
          settings={settings}
          onUpdateSettings={(updates) => setSettings((current) => ({ ...current, ...updates }))}
          initialized
          status="idle"
          onResetStats={() => {}}
          onRerunSetup={() => {}}
          accessibilityGranted
          onCheckForUpdate={async () => {}}
          onDownloadUpdate={() => {}}
          onRestartUpdate={() => {}}
          onOpenUpdate={() => {}}
          updateStatus={{ phase: 'idle' }}
          configureError={null}
          lidState={fixtureLid}
          pageRequest={requestedState === 'settings-folding'
            ? { page: query.get('page') ?? 'recording', target: query.get('target') ?? undefined, token: 849 }
            : copyFixture
            ? (copyRequestReady ? { page: query.get('page') ?? 'general', editorTab: (query.get('editor') ?? undefined) as SettingsEditorTab | undefined, token: 850 } : null)
            : requestedState.startsWith('settings-smart-auto')
              ? { page: 'recording', target: 'microphone', token: 1 }
            : requestedState === 'settings-general'
              ? { page: 'general', token: 1 }
              : requestedState === 'settings-appearance'
                ? { page: 'appearance', token: 1 }
            : requestedState === 'settings-shortcuts'
            ? { page: 'shortcuts', token: 1 }
                        : undefined}
        />
      ) : (
        <main className="relative flex min-h-0 flex-1 overflow-hidden">
          <div className={bannerFixture ? 'main-dashboard-workspace flex flex-col' : 'main-dashboard-workspace'}>
            <div className={bannerFixture ? 'min-h-0 flex-1' : 'contents'}>
            {destination === 'insights' ? (
              <InsightsView
                initialMetric={['insights-speed', 'insights-gap', 'insights-no-speed'].includes(requestedState) ? 'wpm' : 'words'}
                defaultMoreOpen={requestedState === 'insights-more'}
                statsVersion={0}
                dailyWordGoal={settings.dailyWordGoal}
                onDailyWordGoalChange={(dailyWordGoal) => setSettings((current) => ({ ...current, dailyWordGoal }))}
                showPersonalBests={settings.showPersonalBests}
                onShowPersonalBestsChange={(showPersonalBests) => setSettings((current) => ({ ...current, showPersonalBests }))}
                historyEntries={requestedState === 'insights-hours-empty' ? [] : requestedState === 'insights-hours' ? dictationHoursEntries : historyEntries}
                showDictationHours={settings.showDictationHours}
                onShowDictationHoursChange={(showDictationHours) => setSettings((current) => ({ ...current, showDictationHours }))}
                showPaceTrend={settings.showPaceTrend}
                onShowPaceTrendChange={(showPaceTrend) => setSettings((current) => ({ ...current, showPaceTrend }))}
              />
            ) : destination === 'meetings' ? (
              <section className="main-secondary-view" aria-labelledby="meetings-view-title">
                <MeetingsPanel meetings={meetings} historyTools={historyTools} windowedTranscript={query.has('windowed')} onInputSettings={() => {}} playbackBusy={false} />
              </section>
            ) : (
              <HomeDashboard
                historyTools={historyTools}
                historyEntries={homeFixture === 'home-empty' ? [] : historyEntries}
                onClearHistory={() => setHistoryEntries([])}
                onDeleteHistoryEntries={(targets) => setHistoryEntries((current) => removeHistoryEntries(current, targets))}
                onToggleHistoryPinned={(entry) => setHistoryEntries((current) => toggleHistoryEntryPinned(current, entry).entries)}
                onTranscribeFile={() => {}}
                onSelectInput={input => setSettings(current => ({ ...current, ...input }))}
                onInputSettings={() => {}}
                microphonePermission={homeFixture === 'home-mic-denied' ? 'denied' : 'granted'}
                status={homeStatus}
                initialized
                recordingDuration={12}
                audioLevel={status === 'recording' ? 0.045 : 0}
                settings={settings}
                meetings={meetings}
                onRecord={() => {}}
                onStop={() => {}}
              />
            )}
            </div>
            {bannerFixture === 'undo' && (
              <MainErrorBanner tone="notice" message="Dictation moved to Trash" actionLabel="Undo" onAction={() => {}} />
            )}
          </div>
          {(bannerFixture === 'error' || bannerFixture === 'error-long') && (
            <MainErrorBanner
              message={bannerFixture === 'error' ? 'Couldn’t paste into the app.'
                : 'Murmur couldn’t start the microphone. Another app may be using it, or the input device was disconnected while recording.'}
              onDismiss={() => {}}
              actionLabel={bannerFixture === 'error' ? 'Try again' : undefined}
              onAction={bannerFixture === 'error' ? () => {} : undefined}
            />
          )}
          {bannerFixture?.startsWith('file-') && (
            <FileTranscriptionToasts
              queue={fixtureFileQueues[bannerFixture] ?? []}
              error={bannerFixture === 'file-error' ? 'Couldn’t open “Notes.pdf”. Choose an audio or video file.' : ''}
              onCancel={() => {}}
              onDismiss={() => {}}
            />
          )}
        </main>
      )}
      <CommandPalette
        isOpen={requestedState === 'palette' || requestedState === 'palette-transcripts'}
        onClose={() => {}}
        initialQuery={requestedState === 'palette-transcripts' ? (query.get('q') ?? 'transcript') : ''}
        extraResults={requestedState === 'palette-transcripts'
          ? (paletteQuery) => transcriptPaletteCommands(entries, paletteQuery, () => {})
          : undefined}
        commands={[
          { id: 'record', title: 'Start dictation', section: 'Recording', icon: 'mic', hintPrefix: 'Hold', hint: '⇧ Left Shift', run: () => {} },
          { id: 'transcribe', title: 'Transcribe file…', section: 'Recording', icon: 'file', run: () => {} },
          { id: 'paste-last', title: 'Paste last', section: 'History', icon: 'paste', run: () => {} },
          { id: 'history', title: 'Search transcripts', section: 'History', icon: 'search', hint: '⌘F', run: () => {} },
          { id: 'export', title: 'Export history…', section: 'History', icon: 'export', run: () => {} },
          { id: 'insights', title: 'Insights', section: 'Navigation', actionVerb: 'Open', icon: 'insights', run: () => {} },
          { id: 'settings', title: 'Settings', section: 'Navigation', actionVerb: 'Open', icon: 'general', hint: '⌘,', run: () => {} },
          { id: 'logs', title: 'Performance Lab', section: 'Navigation', actionVerb: 'Open', icon: 'performance', hint: '⌘L', run: () => {} },
        ]}
      />
      {(requestedState === 'discovery-hint' || bannerFixture === 'discovery') && (
        <DiscoveryHintToast hint="double_tap_timing" onAction={() => {}} onDismiss={() => {}} />
      )}
      <AboutModal isOpen={requestedState === 'about'} onClose={() => {}} />
      <WhatsNewModal
        update={requestedState === 'whats-new' ? { version: '0.44.2', notes: longUpdateNotes }
          : requestedState === 'whats-new-generated' ? { version: '0.74.0', notes: generatedUpdateNotes }
          : requestedState === 'whats-new-short' ? { version: '0.44.2', notes: shortUpdateNotes } : null}
        onDismiss={() => {}}
      />
      <UpdateModal
        status={requestedState === 'update-dialog-cumulative'
          ? { phase: 'available', version: '0.63.4', notes: cumulativeNotes, isForced: false }
          : requestedState === 'update-dialog-short'
          ? { phase: 'available', version: '0.43.1', notes: shortUpdateNotes, isForced: false }
          : requestedState === 'update-dialog-long'
            ? { phase: 'available', version: '0.43.1', notes: longUpdateNotes, isForced: false }
            : requestedState === 'update-downloading'
              ? { phase: 'downloading', version: '0.44.2', progress: 65 }
              : requestedState === 'update-ready'
                ? { phase: 'ready', version: '0.44.2', isForced: false }
                : { phase: 'idle' }}
        onDownload={() => {}}
        onRetryCheck={() => {}}
        onRestart={() => {}}
        onDismiss={() => {}}
      />
    </div>
  );
}

/** Real updater hook and controls, with only native IPC mocked. */
function UpdateFlowFixture() {
  const updater = useAutoUpdater({ automaticChecksEnabled: false });
  const [settings, setSettings] = React.useState(DEFAULT_SETTINGS);
  return (
    <div data-visual-ready="true" className="flex h-screen flex-col bg-background text-on-surface">
      <header className="flex h-[42px] shrink-0 items-center px-4">
        <span className="text-sm font-semibold">Murmur</span>
        <UpdateIndicator status={updater.updateStatus} onOpen={updater.showAvailableUpdate} onDownload={updater.startDownload} onRestart={updater.restartUpdate} onRetryCheck={updater.checkForUpdate} />
      </header>
      <SettingsPanel settings={settings} onUpdateSettings={(updates) => setSettings((current) => ({ ...current, ...updates }))} initialized status="idle" onResetStats={() => {}} onRerunSetup={() => {}} accessibilityGranted
        onCheckForUpdate={updater.checkForUpdate} onDownloadUpdate={updater.startDownload} onRestartUpdate={updater.restartUpdate} onOpenUpdate={updater.showAvailableUpdate} updateStatus={updater.updateStatus} configureError={null}
        pageRequest={{ page: 'general', token: 1 }}
      />
      <UpdateModal status={updater.isUpdateDialogOpen ? updater.updateStatus : { phase: 'idle' }} onDownload={updater.startDownload} onRestart={updater.restartUpdate} onRetryCheck={updater.checkForUpdate} onDismiss={updater.dismissUpdate} />
    </div>
  );
}

/** Synthetic live words at the native 560pt window width, not dictation proof. */
function DictationPreviewFixture() {
  const text = query.get('text')
    ?? 'Okay, um, one thing I want to clear up is why is it showing me a snippet of my prompt';
  return (
    <div className="flex min-h-screen items-start justify-center bg-[#6b6fae] pt-6">
      <div style={{ width: 460, height: 104 }}>
        <DictationPreviewCard text={text} />
      </div>
    </div>
  );
}

/** The real widened floating pill (production geometry, CSS and components) for
 * every model-problem phrase, so a browser can measure that each one fits. */
function ModelPillFixture() {
  const reasons: ModelUnavailableReason[] = ['notInstalled', 'incomplete', 'downloading', 'unsupported', 'loadFailed'];
  const geometry = overlayGeometryFixture.pillWarning as OverlayGeometry;
  const barRefs = React.useRef<(HTMLDivElement | null)[]>([]);
  return <main data-visual-ready="true" style={{ padding: 16, display: 'grid', gap: 12, justifyItems: 'start' }}>
    {reasons.map((reason) => (
      <div key={reason} data-model-pill={reason} style={{ display: 'flex', width: geometry.windowW, height: geometry.collapsedH }}>
        <OverlayIsland geometry={geometry} expanded={false} active>
          <OverlayPill geometry={geometry} barRefs={barRefs} status="idle"
            visual={{ indicator: { kind: 'modelUnavailable', reason }, showTapMissedLabel: false, waveformVisible: false }} />
        </OverlayIsland>
      </div>
    ))}
  </main>;
}

function MeetingSuggestionOverlayFixture() {
  return <VoiceIslandFixture meetingOnly />;
}

/** Render production primitives for browser-computed measurements, never
 * substitutes for native WKWebView evidence. */
/** Actual production primitives; only native IPC is mocked by this entry. */
function SettingsGeometryFixture() {
  const [changed, setChanged] = React.useState(true);
  return <main data-visual-ready="true" className="settings-workspace" style={{ padding: 24, display: 'block', overflow: 'auto', height: '100%' }}>
    <h1 className="sr-only">Settings geometry</h1>
    <SettingsSection pageId="geometry" title="Delivery geometry">
      <SettingToggle title="Clipboard delivery" description="Copy the complete transcript locally. A long description remains readable at every width without clamping." checked={changed} defaultChecked={false} onChange={() => setChanged(!changed)} />
      <SettingsRow title="Language" description="Choose the language for recognition." control={<Select value="auto" onChange={() => {}} items={[{ value: 'auto', label: 'Automatic' }]} />} />
      <SettingsRow title="Controls" control={<><Button>Default</Button><Button size="sm">Small</Button><Button size="xs">Extra small</Button></>} />
      <SettingsRow title="Input" control={<Input aria-label="Example input" defaultValue="Local text" />} />
      <SettingToggle title="Disabled" description="Unavailable while recording." checked disabled onChange={() => {}} />
      <SettingsUnavailableGroup message="This feature requires a local model."><SettingToggle title="Unavailable" description="Install a model to enable this feature." checked={false} disabled onChange={() => {}} /></SettingsUnavailableGroup>
    </SettingsSection>
    <SettingsCard variant="plain"><Button>Plain one</Button><Button>Plain two</Button></SettingsCard>
    <div className="settings-row-controls" style={{ marginTop: 16 }}>
      <AnimatedSwitch aria-label="Small switch" size="sm" defaultChecked />
      <Select aria-label="Small select" size="sm" value="a" onChange={() => {}} items={[{ value: 'a', label: 'Small' }]} />
      <Select aria-label="Extra small select" size="xs" value="a" onChange={() => {}} items={[{ value: 'a', label: 'Extra small' }]} />
    </div>
    <div className="settings-segmented" style={{ marginTop: 16 }}><button className="settings-segmented-btn" data-selected="true">Selected</button><button className="settings-segmented-btn">Other</button></div>
  </main>;
}

function TypographyFixture() {
  return (
    <main data-visual-ready="true" className="space-y-4 p-6">
      <header className="ui-workspace-page-copy"><h1>Typography</h1><p>Local paths and controls</p></header>
      <div className="ui-window-wordmark">Murmur</div>
      <p className="text-sm">Body text</p>
      <p className="text-xs">Caption text</p>
      <p className="text-[11px]">Small text</p>
      <div className="ui-dashboard-stat"><span className="ui-dashboard-stat-value">1,234</span></div>
      <div className="w-64" data-testid="path-container">
        <MiddleTruncate className="font-mono text-xs" value={query.get('path') ?? '/Users/example/workspaces/murmur-app/docs/features/transcription.md'} />
      </div>
      <DashboardAction variant="primary" onActivate={() => {}}>Primary action</DashboardAction>
      <button type="button" className="ui-icon-button" aria-label="Copy"><Copy /></button>
      <AnimatedDropdown>
        <AnimatedDropdownTrigger>Open menu</AnimatedDropdownTrigger>
        <AnimatedDropdownContent>
          <AnimatedDropdownItem icon={<Folder />}>Open folder <span className="ui-menu-shortcut">⌘O</span></AnimatedDropdownItem>
          <AnimatedDropdownSeparator />
          <AnimatedDropdownItem icon={<Copy />} disabled>Unavailable</AnimatedDropdownItem>
        </AnimatedDropdownContent>
      </AnimatedDropdown>
      <FluidTooltip.Group openDelay={0}>
        <FluidTooltip.Root id="measurement-tooltip">
          <FluidTooltip.Trigger><button type="button" className="ui-dashboard-action">Tooltip trigger</button></FluidTooltip.Trigger>
          <FluidTooltip.Content>Copy the full transcript</FluidTooltip.Content>
        </FluidTooltip.Root>
      </FluidTooltip.Group>
    </main>
  );
}

function SelectFoldReviewFixture() {
  const [open, setOpen] = React.useState(false);
  const [value, setValue] = React.useState('30');
  return <main style={{ width: 360, margin: '80px auto' }}>
    <h1 className="sr-only">Select folding</h1>
    <button type="button" onClick={() => setOpen(true)}>Expand timeout</button>
    <SettingsBranch open={open}>
      <SettingsRow title="Timeout" control={<Select value={value} onChange={setValue}
        items={['30', '60', '120', '180', '300'].map(seconds => ({ value: seconds, label: `${seconds} seconds` }))} />} />
    </SettingsBranch>
  </main>;
}

if (trashFixture) {
  document.documentElement.classList.add('murmur-main-window');
  localStorage.setItem('murmur-appearance', JSON.stringify(createAppearanceDocument(appearance)));
  localStorage.setItem('murmur_onboarding_complete', 'true');
  localStorage.setItem('dictation-settings', JSON.stringify(query.has('dockSmartAuto') ? {
    ...fixtureSettings,
    microphone: query.get('dockSmartAuto') === 'pinned' ? 'fixture-anker' : 'system_default',
    smartAutoMicrophoneEnabled: true,
    smartAutoProbeEnabled: true,
    smartAutoApprovedDeviceIds: ['fixture-built-in'],
    smartAutoPreferredDeviceIds: ['fixture-built-in'],
  } : fixtureSettings));
  localStorage.setItem('dictation-history', JSON.stringify(entries));
}

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    {trashFixture ? (
      <AppearanceProvider><App /></AppearanceProvider>
    ) : requestedState === 'settings-geometry' ? (
      <SettingsGeometryFixture />
    ) : requestedState === 'production-font-roots' ? (
      <main data-visual-ready="true">
        <h1 className="sr-only">Production typography</h1>
        {(['main', 'onboarding', 'diagnostics'] as const).map(surface => (
          <AppSurface key={surface} surface={surface} className="font-serif"><p>{surface} production text</p></AppSurface>
        ))}
      </main>
    ) : requestedState === 'typography' ? (
      <TypographyFixture />
    ) : requestedState === 'update-flow' ? (
      <UpdateFlowFixture />
    ) : requestedState === 'select-fold-review' ? (
      <SelectFoldReviewFixture />
    ) : requestedState === 'voice-island' ? (
      <VoiceIslandFixture />
    ) : requestedState === 'dictation-preview' ? (
      <DictationPreviewFixture />
    ) : requestedState === 'overlay-model-pill' ? (
      <ModelPillFixture />
    ) : requestedState === 'overlay-meeting-suggestion' ? (
      <MeetingSuggestionOverlayFixture />
    ) : (requestedState === 'settings-appearance' || (requestedState === 'settings-folding' && query.get('page') === 'appearance') || (copyFixture && query.get('page') === 'appearance')) ? (
      <AppearanceProvider>
        <VisualFixture />
      </AppearanceProvider>
    ) : (
      <VisualFixture />
    )}
  </React.StrictMode>,
);
