// Settings page registry. Kept apart from SettingsPanel.tsx so the main
// window can read page ids (command palette, deep links) without pulling the
// whole panel into its entry chunk; App loads SettingsPanel lazily.
import type { SettingsEditorTab } from './SettingsEditorsWindow';

export interface SettingsPageRequest {
  page: string;
  token: number;
  editorTab?: SettingsEditorTab;
  target?: string;
}

export const SETTINGS_CATEGORIES = [
  { id: 'general', label: 'General', icon: 'general' },
  { id: 'recording', label: 'Recording', icon: 'recording' },
  { id: 'customize', label: 'Customize', icon: 'customize' },
  { id: 'delivery', label: 'Delivery', icon: 'delivery' },
  { id: 'meetings', label: 'Meetings', icon: 'meetings' },
  { id: 'text', label: 'Text & vocabulary', icon: 'text' },
  { id: 'ai', label: 'AI & models', icon: 'ai' },
  { id: 'appearance', label: 'Appearance', icon: 'appearance' },
] as const;

const DEFAULT_SETTINGS_PAGE = 'general';

export const SETTINGS_TOOLS = [
  { id: 'performance', label: 'Performance Lab', icon: 'performance' },
  { id: 'diagnostics', label: 'Diagnostics', icon: 'diagnostics' },
] as const;

export const AI_DETAIL_PAGES = ['ai-transcription'] as const;
const GENERAL_DETAIL_PAGES = ['shortcuts'] as const;

/** Coerce a requested page id back to a real page — an unknown id opens
 *  General rather than rendering an empty pane. */
export function resolvePage(page: string | undefined): string {
  if (SETTINGS_CATEGORIES.some((category) => category.id === page)) return page as string;
  if (SETTINGS_TOOLS.some((tool) => tool.id === page)) return page as string;
  if ((AI_DETAIL_PAGES as readonly string[]).includes(page ?? '')) return page as string;
  if ((GENERAL_DETAIL_PAGES as readonly string[]).includes(page ?? '')) return page as string;
  if (page === 'dictation') return 'recording';
  if (page === 'model' || page === 'transcription') return 'ai-transcription';
  if (page === 'benchmark') return 'performance';
  if (page === 'text-vocabulary') return 'text';
  if (page === 'app') return 'general';
  return DEFAULT_SETTINGS_PAGE;
}

export function settingsLatencyView(page: string | undefined): string {
  return `settings.${resolvePage(page)}`;
}

export function isMacOSSettingsPlatform(userAgent = typeof navigator === 'undefined' ? '' : navigator.userAgent): boolean {
  return /Macintosh|Mac OS X/.test(userAgent);
}

export const SETTINGS_SEARCH_ITEMS = [
  { page: 'recording', target: 'standby-window', title: 'Microphone standby window', detail: 'Adjust warm microphone standby duration', keywords: 'standby pre roll' },
  { page: 'recording', target: 'pre-roll', title: 'Pre-roll', detail: 'Choose the standby audio prefix', keywords: 'warm capture' },
  { page: 'recording', target: 'sound-cues', title: 'Sound cues', detail: 'Play local recording feedback', keywords: 'audio feedback' },
  { page: 'recording', target: 'sound-volume', title: 'Sound cue volume', detail: 'Adjust local feedback volume', keywords: 'sound preview' },
  { page: 'recording', target: 'meeting-cues', title: 'Meeting cues', detail: 'Play sound cues during meetings', keywords: 'notetaker sound' },
  { page: 'recording', target: 'hotkey-feedback', title: 'Hotkey timing feedback', detail: 'Flash when a double tap misses', keywords: 'shortcut timing' },
  { page: 'recording', target: 'streaming-pipeline', title: 'Streaming speech detection', detail: 'Experimental: detect speech while recording', keywords: 'experimental streaming vad stop latency' },
  { page: 'recording', target: 'smart-auto-stop', title: 'Smart Auto-Stop', detail: 'Manage the optional local end-of-turn model', keywords: 'experimental smart turn' },
  { page: 'delivery', target: 'paste-delay', title: 'Paste delay', detail: 'Wait before automatic paste', keywords: 'milliseconds delivery' },
  { page: 'text', target: 'cleanup-filler', title: 'Remove filler words', detail: 'Remove um and uh during cleanup', keywords: 'cleanup filler' },
  { page: 'text', target: 'cleanup-capitalize', title: 'Capitalize sentences', detail: 'Capitalize cleaned sentence starts', keywords: 'cleanup case' },
  { page: 'text', target: 'project-scan', title: 'Project scan', detail: 'Manage local developer vocabulary', keywords: 'developer terms code folder' },
  { page: 'text', target: 'fuzzy-correction', title: 'Correct close mishearings', detail: 'Match sounds against preferred spellings', keywords: 'smart correction fuzzy' },
  { page: 'text', target: 'homophone-context', title: 'Resolve homophones', detail: 'Currently unavailable; deterministic spelling retained', keywords: 'experimental correction' },
  { page: 'text', target: 'smart-formatting', title: 'Structured writing', detail: 'Format spoken lists and symbols', keywords: 'smart formatting' },
  { page: 'text', target: 'voice-commands', title: 'Spoken formatting', detail: 'Say “new line,” “period,” or “scratch that”', keywords: 'spoken formatting voice commands punctuation new line period scratch that' },
  { page: 'ai-transcription', target: 'model-idle-timeout', title: 'Release model after inactivity', detail: 'Free idle model memory', keywords: 'timeout power adapter' },
  { page: 'meetings', target: 'meeting-calendar', title: 'Calendar suggestion access', detail: 'Manage permission for meeting suggestions', keywords: 'calendar settings permission' },
  { page: 'meetings', target: 'meeting-echo-cancellation', title: 'Reduce speaker echo', detail: 'Experimental meeting echo removal', keywords: 'audio processing' },
  { page: 'general', target: 'overlay-placement', title: 'Recording overlay', detail: 'Notch island or floating pill', keywords: 'placement external display pretend notch waveform bottom' },
  { page: 'general', target: 'overlay-live-words', title: 'Live words', detail: 'Ephemeral provisional words while recording', keywords: 'preview transcript island' },
  { page: 'general', target: 'reset-statistics', title: 'Reset statistics', detail: 'Reset local usage counters', keywords: 'stats clear' },
  { page: 'recording', target: 'microphone', title: 'Microphone', detail: 'Choose an input and check its live level', keywords: 'audio input device test level gain' },
  { page: 'recording', target: 'voice-detection', title: 'Voice detection', detail: 'Adjust silence filtering sensitivity', keywords: 'vad sensitivity noise silence' },
  { page: 'recording', target: 'mute-speakers', title: 'Mute speakers while dictating', detail: 'Keep playback out of transcripts', keywords: 'audio volume quiet lower duck music video media playback output sound' },
  { page: 'recording', target: 'recording-trigger', title: 'Recording trigger', detail: 'Hold, double-tap, or use both', keywords: 'hotkey shortcut key timing feedback' },
  { page: 'recording', target: 'stop-on-silence', title: 'Stop on silence', detail: 'Finish hands-free recordings after quiet', keywords: 'automatic stop vad pause' },
  { page: 'delivery', target: 'auto-paste', title: 'Auto-paste', detail: 'Paste clipboard results into the active app', keywords: 'auto paste autopaste delivery clipboard' },
  { page: 'delivery', target: 'smart-destination', title: 'Smart destination', detail: 'Keep dictation with your recent text field across supported media controls', keywords: 'destination focus media play pause next previous', macOSOnly: true },
  { page: 'delivery', target: 'file-output', title: 'Save to file', detail: 'Save transcript or audio files locally', keywords: 'delivery output folder wav txt' },
  { page: 'delivery', target: 'history', title: 'Transcription history', detail: 'Keep completed dictations on this Mac', keywords: 'save retain local transcripts' },
  { page: 'delivery', target: 'history-retention', title: 'Delete transcripts automatically', detail: 'Remove unpinned transcripts after a set number of days', keywords: 'auto delete expire retention privacy clean up old history days' },
  { page: 'delivery', target: 'history-changes', title: 'Show what Murmur changed', detail: 'Compare raw recognition with delivered text in History', keywords: 'original raw recognition diff compare cleanup corrections heard' },
  { page: 'delivery', target: 'history-profile', title: 'Show app profile in History', detail: 'Tag transcripts with their app profile and filter by app', keywords: 'per app profile override filter tag slack editor which app' },
  { page: 'delivery', target: 'history-palette', title: 'Find transcripts in the command palette', detail: 'Search saved transcripts from ⌘K and copy one', keywords: 'command palette cmd k search find copy transcript history quick' },
  { page: 'delivery', target: 'app-overrides-manual', editorTab: 'app-overrides', title: 'App bundle ID', detail: 'Add an app override by its exact bundle ID', keywords: 'manual advanced profile' },
  { page: 'delivery', target: 'app-overrides', title: 'App overrides', detail: 'Customize delivery for individual apps', keywords: 'profile bundle id per app' },
  { page: 'meetings', target: 'meeting-audio', title: 'Meeting audio', detail: 'Choose whether source audio is retained', keywords: 'capture wav keep delete' },
  { page: 'meetings', target: 'meeting-speakers', title: 'Remote speaker labels', detail: 'Install and enable local per-speaker meeting labels', keywords: 'diarization speaker names model local system audio' },
  { page: 'meetings', target: 'meeting-retention', title: 'Meeting retention', detail: 'Set age and session limits', keywords: 'history days sessions sqlite' },
  { page: 'ai-transcription', target: 'transcription-model', title: 'Speech-to-text model', detail: 'Select and manage the local recognition model', keywords: 'whisper parakeet core ml download speech model' },
  { page: 'ai-transcription', target: 'language', title: 'Transcription language', detail: 'Choose a fixed language or automatic detection', keywords: 'multilingual auto detect' },
  { page: 'text', target: 'punctuation', title: 'Smart punctuation', detail: 'Add punctuation and sentence capitalization', keywords: 'automatic punctuation' },
  { page: 'text', target: 'cleanup', title: 'Transcript cleanup', detail: 'Remove filler words and tidy transcript spacing', keywords: 'filler capitalization' },
  { page: 'text', target: 'vocabulary', title: 'Vocabulary', detail: 'Review identifiers retained from project scans', keywords: 'names spelling project scan developer terms' },
  { page: 'text', target: 'vocabulary-suggestions', editorTab: 'aliases', title: 'Suggestions from history', detail: 'Suggest saved spellings from terms in your transcripts', keywords: 'vocabulary dictionary names learn frequent words history suggest' },
  { page: 'text', target: 'aliases', title: 'Aliases', detail: 'Map spoken variants to canonical spellings', keywords: 'spoken variants canonical spellings replacement' },
  { page: 'appearance', target: 'appearance', title: 'Appearance', detail: 'Theme, accent, contrast, and color controls', keywords: 'dark light colors palette community open vsx vscode import' },
  { page: 'general', target: 'launch-login', title: 'Launch at login', detail: 'Start Murmur when you sign in', keywords: 'startup autostart' },
  { page: 'general', target: 'overlay-calibration', title: 'Calibrate overlay position', detail: 'Fine-tune the overlay position around your Mac’s notch', keywords: 'calibrate calibration overlay position vertical notch dynamic island' },
  { page: 'shortcuts', target: 'shortcuts', title: 'Keyboard shortcuts', detail: 'See every global and main-window shortcut', keywords: 'hotkey key binding command control recording paste' },
  { page: 'general', target: 'setup', title: 'Setup assistant', detail: 'Re-check permissions and model setup', keywords: 'onboarding microphone accessibility' },
  { page: 'general', target: 'updates', title: 'Updates', detail: 'Check for a newer Murmur release', keywords: 'version upgrade' },
  { page: 'performance', target: 'performance', title: 'Performance Lab', detail: 'Compare installed models on this Mac', keywords: 'benchmark speed accuracy' },
  { page: 'diagnostics', target: 'diagnostics', title: 'Diagnostics', detail: 'Inspect events, runs, reports, and transforms', keywords: 'logs performance compare debugger' },
] as const;

/** The name a result shows for the page it lives on. */
export function searchPageLabel(page: string): string {
  if (page.startsWith('ai-')) return 'AI & models';
  return SETTINGS_CATEGORIES.find((category) => category.id === page)?.label
    ?? SETTINGS_TOOLS.find((tool) => tool.id === page)?.label
    ?? page;
}

const normalizeSearch = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** Settings search and the command palette share this matcher, so a setting
 *  found in one is found in the other. */
export function searchSettingsItems(query: string, macOSPlatform: boolean) {
  const needle = normalizeSearch(query);
  if (!needle) return [];
  return SETTINGS_SEARCH_ITEMS.filter((item) =>
    (!('macOSOnly' in item) || !item.macOSOnly || macOSPlatform)
    && normalizeSearch(`${item.title} ${item.detail} ${item.keywords}`).includes(needle));
}
