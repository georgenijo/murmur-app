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
  if (page === 'text-vocabulary' || page === 'customize') return 'text';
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
  { page: 'recording', target: 'sound-volume', title: 'Sound cue volume', labels: ['Volume'], detail: 'Adjust local feedback volume', keywords: 'sound' },
  { page: 'recording', target: 'sound-preview', title: 'Preview sound cues', labels: ['Preview'], detail: 'Play each local cue', keywords: 'sound test listen start stop success failure' },
  { page: 'recording', target: 'meeting-cues', title: 'Meeting cues', detail: 'Play sound cues during meetings', keywords: 'notetaker sound' },
  { page: 'recording', target: 'hotkey-feedback', title: 'Hotkey timing feedback', detail: 'Flash when a double tap misses', keywords: 'shortcut timing' },
  { page: 'recording', target: 'incremental-vad', title: 'Detect speech while recording', labels: ['Detect speech while recording'], detail: 'Shorten the wait after long dictations', keywords: 'incremental vad stop latency' },
  { page: 'recording', target: 'decode-during-speech', title: 'Transcribe while recording', labels: ['Transcribe while recording'], detail: 'Shorten the wait after dictations over 15 seconds', keywords: 'decode during speech stop latency' },
  { page: 'recording', target: 'streaming-pipeline', title: 'Streaming speech detection', labels: ['Streaming speech detection (experimental)'], detail: 'Experimental: detect speech while recording', keywords: 'experimental streaming vad stop latency' },
  { page: 'recording', target: 'smart-auto-stop', title: 'Smart Auto-Stop', labels: ['Smart Auto-Stop (experimental)'], detail: 'Manage the optional local end-of-turn model', keywords: 'experimental smart turn' },
  { page: 'delivery', target: 'paste-delay', title: 'Paste delay', detail: 'Wait before automatic paste', keywords: 'milliseconds delivery' },
  { page: 'text', target: 'cleanup-filler', title: 'Remove filler words', detail: 'Remove um and uh during cleanup', keywords: 'cleanup filler' },
  { page: 'text', target: 'cleanup-capitalize', title: 'Capitalize sentences', detail: 'Capitalize cleaned sentence starts', keywords: 'cleanup case' },
  { page: 'text', target: 'developer-terms', title: 'Developer terms', detail: 'Use developer vocabulary in code and technical apps', keywords: 'code ide technical vocabulary' },
  { page: 'text', target: 'project-scan', title: 'Project scan', detail: 'Manage local developer vocabulary', keywords: 'developer terms code folder' },
  { page: 'text', target: 'smart-correction', title: 'Apply preferred spellings', detail: 'Fix words using your aliases and vocabulary', keywords: 'smart correction aliases vocabulary spelling' },
  { page: 'text', target: 'fuzzy-correction', title: 'Correct close mishearings', detail: 'Match sounds against preferred spellings', keywords: 'smart correction fuzzy' },
  { page: 'text', target: 'homophone-context', title: 'Resolve homophones', detail: 'Currently unavailable; deterministic spelling retained', keywords: 'experimental correction' },
  { page: 'text', target: 'smart-formatting', title: 'Structured writing', detail: 'Format spoken lists and symbols', keywords: 'smart formatting' },
  { page: 'text', target: 'voice-commands', title: 'Spoken formatting', detail: 'Say “new line,” “period,” or “scratch that”', keywords: 'spoken formatting voice commands punctuation new line period scratch that' },
  { page: 'ai-transcription', target: 'model-idle-timeout', title: 'Release model after inactivity', detail: 'Free idle model memory', keywords: 'timeout power adapter' },
  { page: 'ai-transcription', target: 'resumable-coreml-install', title: 'Resumable Core ML download', labels: ['Resumable Core ML download (experimental)'], detail: 'Experimental: keep finished parts if the download stops', keywords: 'experimental parakeet resume retry slow connection' },
  { page: 'ai-transcription', target: 'disk-backed-import', title: 'Low-memory file import', labels: ['Low-memory file import (experimental)'], detail: 'Experimental: temporary files for long recordings', keywords: 'experimental memory ram disk import transcribe file' },
  { page: 'meetings', target: 'meeting-calendar', title: 'Calendar suggestion access', detail: 'Manage permission for meeting suggestions', keywords: 'calendar settings permission' },
  { page: 'meetings', target: 'meeting-echo-cancellation', title: 'Reduce speaker echo', detail: 'Experimental meeting echo removal', keywords: 'audio processing' },
  { page: 'meetings', target: 'skip-unchanged-meeting-backup', title: 'Skip unchanged meeting backups', labels: ['Skip unchanged meeting backups (experimental)'], detail: 'Experimental: faster launch with many meetings', keywords: 'experimental startup launch backup database' },
  { page: 'meetings', target: 'meeting-windowed-transcript', title: 'Faster long transcripts', detail: 'Experimental: load only the lines near the screen', keywords: 'windowed virtual performance slow transcript' },
  { page: 'general', target: 'overlay-placement', title: 'Recording overlay', detail: 'Notch island or floating pill', keywords: 'placement external display pretend notch waveform bottom' },
  { page: 'general', target: 'overlay-live-words', title: 'Live words', detail: 'Ephemeral provisional words while recording', keywords: 'preview transcript island' },
  { page: 'general', target: 'daily-goal', title: 'Daily goal', detail: 'Set a daily word goal for Insights', keywords: 'insights word target progress ring stats' },
  { page: 'general', target: 'insights-personal-bests', title: 'Personal bests', detail: 'Show your best day, week and streak on Insights', keywords: 'insights records stats best' },
  { page: 'general', target: 'insights-dictation-hours', title: 'When you dictate', labels: ['Time of day'], detail: 'Show dictations by hour on Insights', keywords: 'insights time of day hours stats' },
  { page: 'general', target: 'insights-pace-trend', title: 'Pace trend', detail: 'Show weekly speaking pace on Insights', keywords: 'insights wpm speed words per minute stats' },
  { page: 'general', target: 'reset-statistics', title: 'Reset statistics', detail: 'Reset local usage counters', keywords: 'stats clear' },
  { page: 'recording', target: 'microphone', title: 'Microphone', labels: ['Live input level'], detail: 'Choose an input and check its live level', keywords: 'audio input device test level gain' },
  { page: 'recording', target: 'voice-detection', title: 'Voice detection', detail: 'Adjust silence filtering sensitivity', keywords: 'vad sensitivity noise silence' },
  { page: 'recording', target: 'mute-speakers', title: 'Mute speakers while dictating', detail: 'Keep playback out of transcripts', keywords: 'audio volume quiet lower duck music video media playback output sound' },
  { page: 'recording', target: 'recording-trigger', title: 'Recording trigger', detail: 'Hold, double-tap, or use both', keywords: 'hotkey shortcut key timing feedback' },
  { page: 'recording', target: 'trigger-key', title: 'Trigger key', labels: ['Hold key', 'Double-tap key', 'Lid open'], detail: 'Press the key that starts recording', keywords: 'hotkey shortcut fn globe option control shift command record press any key' },
  { page: 'recording', target: 'lid-closed-key', title: 'Different key when the lid is closed', detail: 'Use another trigger key in clamshell mode', keywords: 'clamshell lid closed external keyboard monitor display laptop macbook' },
  { page: 'recording', target: 'lid-closed-trigger-key', title: 'Lid-closed trigger key', labels: ['Lid closed'], detail: 'The key that starts recording while the lid is closed', keywords: 'clamshell external keyboard hotkey shortcut' },
  { page: 'recording', target: 'standby', title: 'Warm microphone standby', detail: 'Keep the mic ready between dictations', keywords: 'standby warm capture indicator' },
  { page: 'recording', target: 'stop-on-silence', title: 'Stop on silence', detail: 'Finish hands-free recordings after quiet', keywords: 'automatic stop vad pause' },
  { page: 'delivery', target: 'auto-paste', title: 'Auto-paste', detail: 'Paste clipboard results into the active app', keywords: 'auto paste autopaste delivery clipboard' },
  { page: 'delivery', target: 'paste-last-shortcut', title: 'Paste last shortcut', detail: 'Paste the last dictation again from anywhere', keywords: 'hotkey retry delivery paste again record press any key' },
  { page: 'delivery', target: 'paste-last-lid-closed', title: 'Paste last with the lid closed', detail: 'A separate Paste last shortcut for clamshell mode', keywords: 'clamshell external keyboard hotkey' },
  { page: 'delivery', target: 'smart-destination', title: 'Smart destination', detail: 'Keep dictation with your recent text field across supported media controls', keywords: 'destination focus media play pause next previous', macOSOnly: true },
  { page: 'delivery', target: 'file-output', title: 'Save transcript to file', detail: 'Save live dictation text as a .txt file', keywords: 'delivery output folder txt' },
  { page: 'delivery', target: 'save-audio', title: 'Save audio to file', detail: 'Save live dictation audio as a .wav file', keywords: 'delivery output folder wav recording' },
  { page: 'delivery', target: 'history', title: 'Save transcription history', detail: 'Keep new dictation and file transcripts on this Mac', keywords: 'save retain local transcripts' },
  { page: 'delivery', target: 'history-retention', title: 'Delete transcripts automatically', detail: 'Remove unpinned transcripts after a set number of days', keywords: 'auto delete expire retention privacy clean up old history days' },
  { page: 'delivery', target: 'keep-recordings', title: 'Keep recordings to improve accuracy', detail: 'Keep dictation audio on this Mac for 30 days', keywords: 'learn training voice audio private delete recordings' },
  { page: 'delivery', target: 'history-changes', title: 'Show what Murmur changed', detail: 'Compare raw recognition with delivered text in History', keywords: 'original raw recognition diff compare cleanup corrections heard' },
  { page: 'delivery', target: 'history-profile', title: 'Show app profile in History', detail: 'Tag transcripts with their app profile and filter by app', keywords: 'per app profile override filter tag slack editor which app' },
  { page: 'delivery', target: 'history-palette', title: 'Find transcripts in the command palette', detail: 'Search saved transcripts from ⌘K and copy one', keywords: 'command palette cmd k search find copy transcript history quick' },
  { page: 'delivery', target: 'notchpill-mirror', title: 'Mirror captions to NotchPill', detail: 'Show your latest dictation in NotchPill', keywords: 'notch pill captions mirror', requiresNotchPill: true },
  { page: 'delivery', target: 'app-overrides-manual', editorTab: 'app-overrides', title: 'App bundle ID', detail: 'Add an app override by its exact bundle ID', keywords: 'manual advanced profile' },
  { page: 'delivery', target: 'app-overrides', title: 'App overrides', detail: 'Customize delivery for individual apps', keywords: 'profile bundle id per app' },
  { page: 'meetings', target: 'meeting-audio', title: 'Keep meeting audio', detail: 'Choose whether source audio is retained', keywords: 'capture wav keep delete' },
  { page: 'meetings', target: 'meeting-speakers', title: 'Label remote speakers', detail: 'Install and enable local per-speaker meeting labels', keywords: 'diarization speaker names model local system audio' },
  { page: 'meetings', target: 'meeting-retention', title: 'Keep transcripts by age', detail: 'Move older meetings to Trash before the next meeting', keywords: 'delete meeting retention history days' },
  { page: 'meetings', target: 'meeting-session-limit', title: 'Session limit', detail: 'Move excess meetings to Trash before the next meeting', keywords: 'meeting retention count sessions' },
  { page: 'meetings', target: 'meeting-fast-open', title: 'Open meetings faster', detail: 'Check the meeting database in the background', keywords: 'experimental speed integrity check rename trash slow' },
  { page: 'meetings', target: 'meeting-speaker-model', title: 'Remote speaker model', detail: 'Download or remove the local speaker labeling model', keywords: 'diarization install' },
  { page: 'meetings', target: 'meeting-suggestions', title: 'Suggest Notetaker for Calendar meetings', detail: 'Offer to take notes when a calendar meeting starts', keywords: 'calendar notetaker suggestion' },
  { page: 'ai-transcription', target: 'transcription-model', title: 'Transcription model', detail: 'Select and manage the local recognition model', keywords: 'speech to text whisper parakeet core ml download speech model' },
  { page: 'ai-transcription', target: 'language', title: 'Transcription language', labels: ['Language'], detail: 'Choose a fixed language or automatic detection', keywords: 'multilingual auto detect' },
  { page: 'text', target: 'punctuation', title: 'Automatic punctuation', detail: 'Add punctuation and sentence capitalization', keywords: 'smart punctuation' },
  { page: 'text', target: 'cleanup', title: 'Transcript cleanup', detail: 'Remove filler words and tidy transcript spacing', keywords: 'filler capitalization' },
  { page: 'text', target: 'vocabulary', title: 'Vocabulary', detail: 'Review identifiers retained from project scans', keywords: 'names spelling project scan developer terms' },
  { page: 'text', target: 'vocabulary-suggestions', editorTab: 'aliases', title: 'Suggestions from history', detail: 'Suggest saved spellings from terms in your transcripts', keywords: 'vocabulary dictionary names learn frequent words history suggest' },
  { page: 'text', target: 'learn-from-edits', title: 'Learn from my edits', detail: 'Save a spelling after you fix it three times', keywords: 'automatic learning corrections names spelling vocabulary mistakes' },
  { page: 'text', target: 'aliases', title: 'Aliases', detail: 'Map spoken variants to canonical spellings', keywords: 'spoken variants canonical spellings replacement' },
  { page: 'appearance', target: 'appearance', title: 'Appearance', detail: 'Theme, accent, contrast, and color controls', keywords: 'dark light colors palette community open vsx vscode import' },
  { page: 'general', target: 'launch-login', title: 'Launch at login', detail: 'Start Murmur when you sign in', keywords: 'startup autostart' },
  { page: 'general', target: 'overlay-calibration', title: 'Calibrate overlay position', detail: 'Fine-tune the overlay position around your Mac’s notch', keywords: 'calibrate calibration overlay position vertical notch dynamic island' },
  { page: 'shortcuts', target: 'shortcuts', title: 'Keyboard shortcuts', detail: 'See recording, Paste Last, and main-window shortcuts', keywords: 'hotkey key binding command control recording paste' },
  { page: 'general', target: 'setup', title: 'Setup assistant', detail: 'Re-check permissions and model setup', keywords: 'onboarding microphone accessibility' },
  { page: 'general', target: 'updates', title: 'Updates', detail: 'Check for a newer Murmur release', keywords: 'version upgrade' },
  { page: 'performance', target: 'performance', title: 'Performance Lab', detail: 'Compare installed models on this Mac', keywords: 'benchmark speed accuracy' },
  { page: 'diagnostics', target: 'diagnostics', title: 'Diagnostics', detail: 'Inspect events, runs, latency, and reports', keywords: 'logs performance compare debugger transforms' },
] as const;

/** The name a result shows for the page it lives on. */
export function searchPageLabel(page: string): string {
  if (page.startsWith('ai-')) return 'AI & models';
  if ((GENERAL_DETAIL_PAGES as readonly string[]).includes(page)) return 'General';
  return SETTINGS_CATEGORIES.find((category) => category.id === page)?.label
    ?? SETTINGS_TOOLS.find((tool) => tool.id === page)?.label
    ?? page;
}

/** The sidebar icon of the page a result opens, so a result looks like its page. */
export function searchPageIcon(page: string): string {
  if (page.startsWith('ai-')) return 'ai';
  if ((GENERAL_DETAIL_PAGES as readonly string[]).includes(page)) return 'general';
  return SETTINGS_CATEGORIES.find((category) => category.id === page)?.icon
    ?? SETTINGS_TOOLS.find((tool) => tool.id === page)?.icon
    ?? 'general';
}

const normalizeSearch = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

type SettingsSearchItem = (typeof SETTINGS_SEARCH_ITEMS)[number];

interface IndexedSettingsSearchItem {
  item: SettingsSearchItem;
  index: number;
  macOSOnly: boolean;
  requiresNotchPill: boolean;
  names: string[];
  nameWords: string[];
  nameText: string;
  rest: string;
}

const INDEXED_SETTINGS_SEARCH_ITEMS: readonly IndexedSettingsSearchItem[] = SETTINGS_SEARCH_ITEMS.map((item, index) => {
  const names = [item.title, ...('labels' in item ? item.labels : [])].map(normalizeSearch);
  const nameText = names.join(' ');
  return {
    item,
    index,
    macOSOnly: 'macOSOnly' in item && Boolean(item.macOSOnly),
    requiresNotchPill: 'requiresNotchPill' in item && Boolean(item.requiresNotchPill),
    names,
    nameWords: nameText.split(' '),
    nameText,
    rest: normalizeSearch(`${item.detail} ${item.keywords}`),
  };
});

const SETTINGS_ITEM_NAMES_CACHE = new WeakMap<SettingsSearchItem, string[]>();
for (const entry of INDEXED_SETTINGS_SEARCH_ITEMS) {
  SETTINGS_ITEM_NAMES_CACHE.set(entry.item, entry.names);
}

/** Words of the query, as the matcher and match highlighting split them. */
export function settingsSearchTokens(query: string): string[] {
  const needle = normalizeSearch(query);
  return needle ? needle.split(' ') : [];
}

/** Score for one item, or null when any query word is missing. Words are
 *  ANDed in any order. A word in the label beats one in the description or
 *  keywords, and the whole query as the label beats both. */
function settingsItemNames(item: SettingsSearchItem): string[] {
  const cached = SETTINGS_ITEM_NAMES_CACHE.get(item);
  if (cached) return cached;
  return [item.title, ...('labels' in item ? item.labels : [])].map(normalizeSearch);
}

/** True when the query is the start of the item's title or an on-screen label. */
export function settingsLabelStartsWith(item: SettingsSearchItem, query: string): boolean {
  const needle = settingsSearchTokens(query).join(' ');
  return needle !== '' && settingsItemNames(item).some((name) => name.startsWith(needle));
}

function scoreIndexedSettingsItem(entry: IndexedSettingsSearchItem, needle: string, tokens: string[]): number | null {
  const { names, nameWords, nameText, rest } = entry;
  let score = 0;
  for (let t = 0; t < tokens.length; t += 1) {
    const token = tokens[t];
    let matchedWordPrefix = false;
    for (let w = 0; w < nameWords.length; w += 1) {
      if (nameWords[w].startsWith(token)) {
        matchedWordPrefix = true;
        break;
      }
    }
    if (matchedWordPrefix) score += 3;
    else if (nameText.includes(token)) score += 2;
    else if (rest.includes(token)) score += 1;
    else return null;
  }
  let exact = false;
  let starts = false;
  let includes = false;
  for (let i = 0; i < names.length; i += 1) {
    const name = names[i];
    if (name === needle) { exact = true; break; }
    if (!starts && name.startsWith(needle)) starts = true;
    else if (!starts && !includes && name.includes(needle)) includes = true;
  }
  if (exact) score += 1000;
  else if (starts) score += 500;
  else if (includes) score += 250;
  return score;
}

/** Settings search and the command palette share this matcher, so a setting
 *  found in one is found in the other. Best match first; index order breaks ties. */
export function searchSettingsItems(query: string, macOSPlatform: boolean, notchPillInstalled = false): SettingsSearchItem[] {
  const tokens = settingsSearchTokens(query);
  if (tokens.length === 0) return [];
  const needle = tokens.join(' ');
  const matches: { item: SettingsSearchItem; index: number; score: number }[] = [];
  for (let i = 0; i < INDEXED_SETTINGS_SEARCH_ITEMS.length; i += 1) {
    const entry = INDEXED_SETTINGS_SEARCH_ITEMS[i];
    if ((entry.macOSOnly && !macOSPlatform) || (entry.requiresNotchPill && !notchPillInstalled)) continue;
    const score = scoreIndexedSettingsItem(entry, needle, tokens);
    if (score !== null) matches.push({ item: entry.item, index: entry.index, score });
  }
  matches.sort((a, b) => (b.score - a.score) || (a.index - b.index));
  return matches.map(({ item }) => item);
}
