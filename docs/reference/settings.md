# User Settings Reference

This document describes Murmur's user-configurable settings. Settings are managed on the frontend by the `useSettings` hook, persisted durably to a Rust-owned `settings.json`, and cached in `localStorage` for synchronous reads. Relevant settings are pushed to the Rust backend via the `configure_dictation` command.

For the hook that manages settings, see [hooks.md](hooks.md). For the backend command that receives configuration, see [commands.md](commands.md).

---

## Settings Overview

Dictation settings are one JSON object, stored durably in `settings.json` and
cached in `localStorage` under the key `dictation-settings`. Appearance is an
independent versioned active document under `murmur-appearance`, with saved
themes in `murmur-theme-library`; neither is merged into this interface or
emitted through `dictation-settings`.

The native Settings workspace opens on **General**. The gear button, `⌘,`, and
overlay Settings action all open this same page. **Customize** remains available
in the sidebar as a hub of independent destinations: **Text & vocabulary** and
**App overrides**.
Each destination opens its owning page or editor, shows **Back to Customize**,
and restores focus to its source row on return. Contextual links from Home use
the same routes, so they cannot leave the user trapped in a detail page.

The persistent navigation (`SETTINGS_CATEGORIES` in `settingsPages.ts`) keeps
the complete workspace available: General, Recording, Customize,
Delivery, Meetings, Text & vocabulary, AI & models, and Appearance. Performance
Lab and Diagnostics remain in the Tools group. The search field routes matching
rows to their owning page. Power-user controls are collapsed under **Advanced**
disclosures.

General links to a read-only **Keyboard Shortcuts** detail page. It derives two
global shortcut rows from the current `Settings` object and four fixed
main-window rows from `keyboardShortcuts.ts`. Each global row reports its live
binding and availability, then links to the page that owns the setting. Returning
from an owner restores focus to the source row. The same detail page is available
from the `Settings: Keyboard Shortcuts` command in the command palette. When
Murmur is disabled, the page marks recording
shortcuts as paused while retaining their configured binding labels.
Paste Last remains available, matching the native listener behavior.

Changing pages only changes presentation. It does not rename, discard, or
reinterpret persisted fields. A round-trip compatibility test serializes and
reloads every current `Settings` field, including tri-state app overrides and
IDE roots.

**Source file:** `app/src/lib/settings.ts`

The live microphone monitor is operational state, not a setting. It starts
automatically on Recording Settings, uses the persisted `microphone` ID, keeps
no audio, yields to real dictation, resumes afterward, and stops when Recording
Settings is left or hidden.

The microphone list is operational state too. One Rust-owned schema-v2 snapshot
is invalidated by a passive signed-worker Core Audio listener, refreshed at
startup, and guarded by a bounded five-minute backend fallback, never by
Settings focus. Refresh work coalesces and defers through every capture-owned
phase until joined-worker `Idle`. Settings accepts only strictly validated,
same-or-newer revisions; a failed refresh keeps the previous list visibly stale
but cannot prove an explicit device is available. Display names and stable IDs
stay local, while shipped state receives only a count/default-available/success
aggregate.

**TypeScript interface and defaults** (full current shape from `settings.ts`):

```typescript
interface Settings {
  // Transcription
  model: ModelOption;
  language: string;
  vadSensitivity: number;
  idleTimeoutMinutes: number;

  // Recording
  recordingMode: RecordingMode;
  doubleTapKey: DictationKey;              // the lid-open key when lidClosedKeyEnabled
  lidClosedKeyEnabled: boolean;
  lidClosedKey: DictationKey;
  hotkeyMissFeedback: boolean;
  dailyWordGoal: number;                   // 0 = off (default)
  showPersonalBests: boolean;              // off by default
  showDictationHours: boolean;             // off by default
  showPaceTrend: boolean;                  // off by default
  autoStopSilenceMs: number;               // 0 = off (default)
  smartAutoStopEnabled: boolean;           // off by default
  microphone: string;
  microphoneIdMigrationComplete: boolean;  // durable proof marker
  smartAutoMicrophoneEnabled: boolean;
  smartAutoProbeEnabled: boolean;
  smartAutoApprovedDeviceIds: string[];
  smartAutoPreferredDeviceIds: string[];
  smartAutoAllowContinuity: boolean;
  captureStandbyEnabled: boolean;
  captureStandbySeconds: number;
  capturePreRollMs: number;
  muteSpeakersWhileDictating: boolean;
  disabled: boolean;

  // Delivery
  autoPaste: boolean;
  smartDestinationEnabled: boolean;
  autoPasteDelayMs: number;
  pasteLastShortcut: PasteLastShortcut | null;
  pasteLastShortcutLidClosed: PasteLastShortcut | null; // null follows pasteLastShortcut
  retainHistory: boolean;
  vocabularySuggestions: boolean;
  historyRetentionDays: 0 | 1 | 7 | 30 | 90; // 0 = never
  historyShowRecognition: boolean;        // display-only History comparison
  historyShowProfile: boolean;            // display-only History profile tag and App filter
  paletteTranscriptSearch: boolean;       // display-only ⌘K transcript rows; Enter copies one
  meetingRetainAudio: boolean;
  meetingDiarization: boolean;
  meetingEchoCancellationEnabled: boolean;
  skipUnchangedMeetingBackup: boolean;     // experimental; Settings → Meetings → Advanced
  meetingWindowedTranscript: boolean;     // display-only; experimental
  meetingSuggestionsEnabled: boolean;
  meetingRetentionDays: number;            // 0 = no age limit
  meetingMaxSessions: number;
  meetingFastOpenEnabled: boolean;         // experimental; Settings → Meetings → Advanced
  soundCuesEnabled: boolean;
  soundCueVolume: number;
  meetingSoundCuesEnabled: boolean;
  saveTranscript: boolean;
  saveAudio: boolean;
  keepRecordings: boolean;                 // private 30-day store; does not affect auto-paste
  learnFromEdits: boolean;                 // follow pasted text for a minute, learn corrected words
  mirrorToNotchPill: boolean;
  outputDir: string;

  // Text intelligence
  smartPunctuation: boolean;
  cleanupEnabled: boolean;
  cleanupRemoveFiller: boolean;
  cleanupCapitalize: boolean;
  smartFormattingEnabled: boolean;
  correctionEnabled: boolean;
  correctionFuzzy: boolean;
  homophoneContextEnabled: boolean;
  streamingPipelineEnabled: boolean;       // experimental; Settings → Recording → Advanced
  incrementalVadEnabled: boolean;          // regular VAD model while recording; streamingPipelineEnabled wins
  resumableCoremlInstall: boolean;         // experimental; Settings → AI & models → Transcription → Advanced
  diskBackedImport: boolean;               // experimental; Settings → AI & models → Transcription → Advanced
  decodeDuringSpeechEnabled: boolean;      // decode finished Core ML windows while recording (implies incremental VAD); streamingPipelineEnabled wins, and it is off for a recording with vocabulary
  voiceCommandsEnabled: boolean;           // shown as "Spoken formatting"
  vocabularyEntries: VocabularyEntry[];
  customVocabulary: string;                // @deprecated derived mirror
  codeVocabEnabled: boolean;
  codeVocabFolder: string;
  codeVocabLastScan: VocabScanSummary | null;

  // Per-app
  appProfiles: AppProfile[];

  // Performance Lab
  benchmarkOutputDir: string;
  benchmarkAutoSave: boolean;

  // System
  launchAtLogin: boolean;
  overlayVerticalOffset: number;           // integer points, -12 through +12
  overlayPlacement: 'notch' | 'floating_pill';
  overlayLiveWords: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  // FluidAudio runs Parakeet v3 on the Apple Neural Engine. Existing persisted
  // Whisper and sherpa selections remain valid and are never force-migrated.
  model: 'parakeet-ultra-coreml',
  doubleTapKey: 'shift_l',
  lidClosedKeyEnabled: false,
  lidClosedKey: 'shift_l',
  // 'auto' lets Whisper auto-detect the spoken language ("just works"); the
  // non-Whisper models may auto-detect or ignore this value.
  language: 'auto',
  autoPaste: false,
  smartDestinationEnabled: false,
  // Native CGEvents can paste immediately in the common case. Apps that move
  // focus asynchronously can still opt into a settling delay in Settings.
  autoPasteDelayMs: 0,
  pasteLastShortcut: null,
  pasteLastShortcutLidClosed: null,
  recordingMode: 'hold_down',
  hotkeyMissFeedback: false,
  dailyWordGoal: 0,
  showPersonalBests: false,
  showDictationHours: false,
  showPaceTrend: false,
  soundCuesEnabled: true,
  soundCueVolume: 45,
  meetingSoundCuesEnabled: false,
  // Opt-in: a recording that ends itself is a surprise until you ask for it.
  autoStopSilenceMs: 0,
  smartAutoStopEnabled: false,
  microphone: 'system_default',
  microphoneIdMigrationComplete: true,
  smartAutoMicrophoneEnabled: false,
  smartAutoProbeEnabled: false,
  smartAutoApprovedDeviceIds: [],
  smartAutoPreferredDeviceIds: [],
  smartAutoAllowContinuity: false,
  launchAtLogin: false,
  overlayVerticalOffset: 0,
  overlayPlacement: 'notch',
  overlayLiveWords: true,
  vadSensitivity: 50,
  idleTimeoutMinutes: 5,
  captureStandbyEnabled: false,
  captureStandbySeconds: 300,
  capturePreRollMs: 450,
  customVocabulary: '',
  vocabularyEntries: [],
  vocabularySuggestions: false,
  disabled: false,
  smartPunctuation: true,
  retainHistory: true,
  historyRetentionDays: 0,
  historyShowRecognition: false,
  historyShowProfile: false,
  paletteTranscriptSearch: false,
  meetingRetainAudio: false,
  meetingDiarization: false,
  meetingEchoCancellationEnabled: false,
  skipUnchangedMeetingBackup: false,
  meetingWindowedTranscript: false,
  meetingSuggestionsEnabled: false,
  meetingRetentionDays: 0,
  meetingMaxSessions: 100,
  meetingFastOpenEnabled: false,
  saveTranscript: false,
  saveAudio: false,
  keepRecordings: false,
  learnFromEdits: false,
  mirrorToNotchPill: false,
  outputDir: '',
  benchmarkOutputDir: '',
  benchmarkAutoSave: false,
  appProfiles: [],
  voiceCommandsEnabled: false,
  cleanupEnabled: false,
  smartFormattingEnabled: false,
  cleanupRemoveFiller: true,
  cleanupCapitalize: true,
  codeVocabEnabled: false,
  codeVocabFolder: '',
  codeVocabLastScan: null,
  // Correction on by default: it's the fix that makes vocab actually apply on the
  // non-Whisper engines. A no-op when there's no vocabulary configured.
  correctionEnabled: true,
  correctionFuzzy: true,
  homophoneContextEnabled: false,
  streamingPipelineEnabled: false,
  incrementalVadEnabled: false,
  resumableCoremlInstall: false,
  diskBackedImport: false,
  decodeDuringSpeechEnabled: false,
  muteSpeakersWhileDictating: false,
};
```

---

## Transcription Settings

| Setting | Type | Default | Valid Options/Range | Description |
|---------|------|---------|-------------------|-------------|
| `model` | `ModelOption` | Parakeet Ultra | Nine catalog identifiers listed below | The exact transcription model to use. Unknown identifiers fail closed; Murmur does not automatically choose another model. |
| `language` | `string` | `'auto'` | A value from `LANGUAGE_OPTIONS` | Transcription language. `'auto'` lets multilingual models detect the language; the runtime capability catalog disables language selection for English-only models. |

### Model Options

| Value | Label | Size | Backend |
|-------|-------|------|---------|
| `parakeet-ultra-coreml` | Parakeet Ultra | ~630 MB | FluidAudio (Apple Neural Engine) |
| `parakeet-tdt-0.6b-v3-coreml` | Parakeet Core ML | ~470 MB | FluidAudio (Apple Neural Engine) |
| `cohere-transcribe-2` | Cohere Transcribe 2 | ~1.7 GB | transcribe.cpp in the speech helper (Metal GPU) |
| `parakeet-tdt-0.6b-v2-fp16` | Parakeet TDT 0.6B (English, fast) | ~1.2 GB | sherpa-onnx (CPU) |
| `tiny.en` | Whisper Tiny (English) | ~75 MB | Whisper (Metal GPU) |
| `base.en` | Whisper Base (English) | ~150 MB | Whisper (Metal GPU) |
| `small.en` | Whisper Small (English) | ~500 MB | Whisper (Metal GPU) |
| `medium.en` | Whisper Medium (English) | ~1.5 GB | Whisper (Metal GPU) |
| `large-v3-turbo` | Whisper Large Turbo | ~1.6 GB | Whisper (Metal GPU) |

New installs default to Core ML. Rust initializes `base.en` until the frontend
applies the persisted default. Runtime capabilities, install state, and
lifecycle state are not settings and are never persisted to localStorage.
Settings exposes this through the single model selector and marks the supported
Core ML entry Recommended; there is no second accelerator switch with hidden
model-selection side effects.

---

## Recording Settings

| Setting | Type | Default | Valid Options/Range | Description |
|---------|------|---------|-------------------|-------------|
| `recordingMode` | `RecordingMode` | `'hold_down'` | `'hold_down'`, `'double_tap'`, `'both'` | How recording is triggered via keyboard. Hold-down: press-and-hold to record. Double-tap: double-tap to start, single-tap to stop. Both: combined mode with deferred hold promotion. |
| `doubleTapKey` | `DictationKey` | `'shift_l'` | A trigger key id: a modifier (`'shift_l'`, `'shift_r'`, `'alt_l'`, `'alt_r'`, `'ctrl_l'`, `'ctrl_r'`, `'cmd_l'`, `'cmd_r'`, `'fn'`), `'f1'`–`'f24'`, an arrow (`'up'`, `'down'`, `'left'`, `'right'`), or a non-typing raw macOS key code `'code_<n>'` (e.g. `'code_115'` Home). Ids that type text are invalid. The grammar is shared with the native listener; `app/src/lib/keyIdContract.json` is checked by both test suites. | The key used for recording triggers, recorded by pressing it. `'fn'` also enables key-down capture. Used by all three recording modes as the trigger key. Label in the settings UI changes based on `recordingMode`. When `lidClosedKeyEnabled`, this is the lid-open key. An invalid persisted id loads as the default. |
| `lidClosedKeyEnabled` | `boolean` | `false` | `true` / `false` | Use `lidClosedKey` (and `pasteLastShortcutLidClosed`, when set) while a MacBook's lid is closed. Only an explicit `true` enables it. Macs without a lid always use the lid-open keys. |
| `lidClosedKey` | `DictationKey` | `'shift_l'` | Same as `doubleTapKey` | Trigger key while the lid is closed. A recording in progress finishes on the key that started it. An invalid persisted id loads as the default. |
| `hotkeyMissFeedback` | `boolean` | `false` | `true` / `false` | In Double-Tap or Both mode, briefly flashes the overlay amber when the 400ms second-tap window expires. It does not fire for holds, modifier shortcuts, processing skips, or successful gestures. Frontend/overlay only. |
| `dailyWordGoal` | `number` | `0` | `0` (off) or a whole number of words, capped at 100,000 | Insights daily word goal, set from the Insights page (Off, 250, 500, 1,000, 2,000, 5,000). Shows today's progress, days met in the last 7, and a goal streak from local daily word counts. Display only; never changes transcription or delivery. Invalid values load as off. |
| `showPersonalBests` | `boolean` | `false` | `true` / `false` | Insights Personal bests card, switched on from the Insights page. Shows most words in a day, best calendar week, most dictations in a day and longest recording streak from local daily statistics. Display only; never changes transcription or delivery. Only an explicit `true` enables it. |
| `showDictationHours` | `boolean` | `false` | `true` / `false` | Insights **When you dictate** card, switched on from the Insights page. Counts spoken dictations retained in History by local hour and shows the busiest hour, a 24-hour plot and morning/afternoon/evening/night shares. Display only; never changes transcription, delivery or history. Only an explicit `true` enables it. |
| `showPaceTrend` | `boolean` | `false` | `true` / `false` | Insights **Pace trend** card, switched on from the Insights page. Shows pooled weekly speaking pace over the last 12 calendar weeks from local daily statistics, the last 4 weeks against the 4 before, and the fastest and slowest weeks. Display only; never changes transcription, delivery, history or statistics. Only an explicit `true` enables it. |
| `autoStopSilenceMs` | `number` | `0` | `0` (Off), `1500`, `2500`, `4000` | Trailing silence after which a recording stops itself. Applies to any recording **not started by holding the trigger key** (double-tap, button, overlay, locked mode); while the key is physically held the release owns the stop. The detector arms only after it has heard speech, so a silent start never self-terminates. Any value outside the allow-list — including a tampered or absent one — coerces back to Off. Frontend only. |
| `smartAutoStopEnabled` | `boolean` | `false` | `true` / `false` | Smart Auto-Stop: at each pause of a recording Stop on Silence would end, ask the local Smart Turn model whether the speaker is done and stop early when it is. `autoStopSilenceMs` stays the ceiling, so it does nothing while that is Off or the model is not downloaded. Only an explicit `true` enables it. |
| `vadSensitivity` | `number` | `50` | 0 (Off), 5-100; step 5 in UI | Voice Activity Detection sensitivity. Off skips VAD for the lowest post-release latency but gives up no-speech rejection. For non-zero values, higher values keep more audio and lower values trim silence more aggressively; the backend threshold is `1.0 - (sensitivity / 100.0)`. Clamped to 0-100 by the backend. |
| `disabled` | `boolean` | `false` | `true` / `false` | Global disable. Toggle it from the tray or the Notch island's quick settings. The Floating pill is hidden when idle, so use the tray to re-enable Murmur in that mode. |
| `idleTimeoutMinutes` | `number` | `5` | `5`, `15`, `-1` (Never on power adapter), `0` (Never) | How long an idle loaded model stays resident before the runtime releases it. `0` keeps it loaded indefinitely. `-1` keeps it loaded while the Mac draws adapter or desktop power and releases it after 5 minutes on battery or when the power source is unknown. Other values fall back to 5. |
| `meetingRetainAudio` | `boolean` | `false` | `true` / `false` | Keeps each meeting chunk WAV after its transcript commits. Off deletes the WAV only after the corresponding SQLite transaction succeeds. |
| `meetingDiarization` | `boolean` | `false` | `true` / `false` | Captures a private bounded copy of the Them channel and runs local post-meeting speaker refinement when the auxiliary model is installed. The temporary WAV is independent of `meetingRetainAudio` and is removed after every terminal path. |
| `meetingEchoCancellationEnabled` | `boolean` | `false` | `true` / `false` | Experimental helper-side speaker-echo reduction for the Me channel. Processing failures bypass to the original microphone stream; Them remains unchanged. |
| `skipUnchangedMeetingBackup` | `boolean` | `false` | `true` / `false` | Experimental. Launch checkpoints the meeting store after its integrity check and makes a new backup only when the database changed since the newest one. Read natively from `settings.json` before the store opens, so a change applies at the next launch. |
| `meetingWindowedTranscript` | `boolean` | `false` | `true` / `false` | Experimental and display-only. Meetings of 1,000 lines or more mount only the lines near the viewport, plus any line holding the selection, caret or keyboard focus. |
| `meetingRetentionDays` | `number` | `0` | 0–3650; UI offers No age limit, 30 days, 90 days, and 1 year | Older meetings move to Trash for 30 days when retention runs before a new meeting. `0` turns off age-based moves. A restore restarts the age clock. |
| `meetingMaxSessions` | `number` | `100` | 1–10,000 | Pruning before a new meeting moves excess non-active sessions to Trash for 30 days. Restored meetings are ordered by restore time for this limit. |
| `meetingFastOpenEnabled` | `boolean` | `false` | `true` / `false` | Experimental. Opening, renaming, trashing, restoring, counting Trash and pruning reuse one meeting database connection that already passed the full integrity check, instead of repeating that check each time. The check still runs at launch, after any SQLite error and when the database file is replaced, and in the background when one of these actions comes 10 minutes or more after the last check. Permanent deletion always checks first. |
| `meetingSuggestionsEnabled` | `boolean` | `false` | `true` / `false` | Offers to start Notetaker for supported Calendar calls. Capture starts only after you accept. |
| `soundCuesEnabled` | `boolean` | `true` | `true` / `false` | Plays output-only start, stop, delivery-success, and failure cues for dictation. |
| `soundCueVolume` | `number` | `45` | Integer 0–100 | Volume used for runtime cues and Settings previews. |
| `meetingSoundCuesEnabled` | `boolean` | `false` | `true` / `false` | Opts meeting capture into lifecycle cues; recurring meeting cues are suppressed by default. |

### Recording Mode Details

| Mode | Trigger Key Label | Behavior |
|------|------------------|----------|
| `hold_down` | "Hold Key" | Hold to start recording, release to stop and transcribe. |
| `double_tap` | "Double-Tap Key" | Double-tap to start recording, single-tap to stop. |
| `both` | "Trigger Key" | Hold to record (with 200ms promotion delay), or double-tap to start and single-tap to stop. |

---

## Output Settings

| Setting | Type | Default | Valid Options/Range | Description |
|---------|------|---------|-------------------|-------------|
| `autoPaste` | `boolean` | `false` | `true` / `false` | Stored preference for automatically pasting transcribed text after clipboard copy. Requires macOS Accessibility permission. Text is always copied. When either file-output toggle is on, the UI shows auto-paste unavailable without overwriting this preference. An enabled preference is labeled paused and resumes when file output is off; a disabled preference remains off. |
| `smartDestinationEnabled` | `boolean` | `false` | `true` / `false` | macOS-only opt-in that keeps dictation associated with the recent text field while supported media controls are used. The switch is available only while auto-paste is active and file output is off. If auto-paste or file output makes it unavailable, the enabled preference remains stored and resumes when delivery is eligible again. If no field can be proven, delivery uses normal auto-paste; secure fields, media without a retained field, and changed destinations stay on the clipboard. Missing or malformed persisted values fail closed to `false`. |
| `autoPasteDelayMs` | `number` | `0` | 0–500 ms, step 10 in UI | Delay in milliseconds before auto-paste fires, to allow window focus to settle. Zero uses the immediate native-paste fast path; increase it only for apps that move focus asynchronously. The backend clamps this value to the 0–500 range. The slider is shown when auto-paste is on and file output is off. |
| `pasteLastShortcut` | `PasteLastShortcut \| null` | `null` | A combination id `[ctrl+][alt+][shift+][cmd+]<key>` with at least one of ⌃, ⌥ or ⌘ (e.g. `'shift+cmd+v'` ⇧⌘V), or `null` to disable. ⌘ alone with A, C, V, X, Z, Q, W, H, M, Tab, Space, Comma, K, F or L is reserved. | Configures the global Paste Last / Retry Delivery chord, recorded by pressing it. Modifiers match exactly and either side counts. Changes take effect immediately; invalid or reserved identifiers fail closed, and native registration failure leaves the last working value selected. Retried text stays memory-only and uses the normal secure delivery checks. Settings v4 migrates the former `pasteLastShortcutEnabled: true` to ⇧⌘V and `false`/absent to Disabled; the earlier ids `'command_shift_v'`, `'command_option_v'` and `'command_control_v'` load as `'shift+cmd+v'`, `'alt+cmd+v'` and `'ctrl+cmd+v'`. |
| `pasteLastShortcutLidClosed` | `PasteLastShortcut \| null` | `null` | Same as `pasteLastShortcut`; `null` follows it | Paste Last chord while the lid is closed and `lidClosedKeyEnabled` is on. Only the chord for the current lid state is registered. |
| `retainHistory` | `boolean` | `true` | `true` / `false` | Persist new microphone and imported-file transcripts in local History. Turning it off leaves active History in place, empties Dictation Trash, and prevents new entries and recoverable dictation deletions. Delivery and content-free statistics continue. |
| `vocabularySuggestions` | `boolean` | `false` | `true` / `false` | Shows the opt-in **Suggestions from history** card in the Aliases editor. When on, recurring names and identifiers from local saved transcripts are listed in memory for an explicit Add or Dismiss. It never changes delivered text by itself. |
| `historyRetentionDays` | `0 \| 1 \| 7 \| 30 \| 90` | `0` | `0` (Never), `1`, `7`, `30`, `90` | When non-zero, old unpinned entries leave History on enable, at launch, and hourly while the app is open. They move to Trash for 30 days if Save transcription history is on; otherwise they are removed directly. Age runs from the original timestamp or the most recent restore. Pinned, future-dated, and unusably dated entries are kept. Choosing a window that removes existing entries asks for confirmation naming the count. Statistics, meetings, and files written by file output are not affected. Invalid values fall back to `0`. |
| `saveTranscript` | `boolean` | `false` | `true` / `false` | When enabled, each live dictation's transcript is written to a sequentially numbered `.txt` (`murmur-0001`, `murmur-0002`, …) in the output folder. When `saveTranscript` or `saveAudio` is on, auto-paste is suppressed (clipboard copy still happens). |
| `saveAudio` | `boolean` | `false` | `true` / `false` | When enabled, each live dictation's audio is written to a matching `.wav` (16kHz mono, 16-bit PCM) in the output folder. |
| `keepRecordings` | `boolean` | `false` | `true` / `false` | Keeps each delivered dictation privately for 30 days in `kept-recordings` inside Murmur's data folder: a 16 kHz mono WAV and a JSON file with what the model heard and what was delivered. Written after the paste, so auto-paste still works. Skipped while macOS reports a password field or other secure input, and for clips under half a second or over ten minutes. Turning it off keeps what is stored until its 30 days end; **Delete recordings** removes everything at once. The store holds at most 2 GB, oldest removed first. Nothing is uploaded. |
| `learnFromEdits` | `boolean` | `false` | `true` / `false` | After an auto-paste, reads that one text field through Accessibility once a second for up to a minute, until the text is gone, another dictation is pasted, or macOS reports secure input. Password fields and fields over 20,000 characters are skipped. A short word-for-word replacement of a name or term, made the same way three times in a row, becomes a saved spelling. Leaving the word as heard starts the count again, and a single ordinary English word is never replaced. Only the word pairs and their counts are stored, in `learned-edits.json` inside Murmur's data folder; turning the setting off deletes them. A learned spelling that is removed in Aliases is not learned again. |
| `mirrorToNotchPill` | `boolean` | `false` | `true` / `false` | When enabled, the final transcript of each dictation is mirrored to `~/Library/Application Support/local-dictation/latest-caption.json` as `{text, timestamp}`, so NotchPill can display what was just said. The toggle is shown only when macOS Launch Services finds NotchPill's `com.local.notchpill` bundle. If NotchPill is removed, mirroring becomes dormant and the caption file is deleted without overwriting the saved preference; reinstalling the app restores the prior choice. Off by default. The file is owner-only (`0600`), holds only the most recent caption — each write replaces the last — and is written after the clipboard, best-effort, so it can never delay or affect dictation output. Nothing leaves the device. Switching the setting off deletes the file. |
| `outputDir` | `string` | `''` | Any absolute folder path, or `''` for default | Destination for saved transcript/audio files. Empty means the app default (`Documents/Murmur`, created on first write). Set via a folder picker (`dialog:allow-open`). |
| `benchmarkOutputDir` | `string` | `''` | Any absolute folder path, or `''` for default | Destination for saved Performance Lab benchmark reports (`benchmark-<version>-<machine>-<createdAt>.json`). Empty means the app default (`Documents/Murmur`, created on first write). Kept separate from `outputDir` so benchmark JSON doesn't mix with dictation transcripts/audio. Set via a folder picker in the Performance Lab. |
| `benchmarkAutoSave` | `boolean` | `false` | `true` / `false` | When enabled, each completed benchmark run is written to `benchmarkOutputDir` automatically (in addition to the 10-slot in-app history), so reports survive the localStorage cap. Best-effort: a write failure surfaces an error but does not fail the run. |

### Smart destination privacy and limits

Smart destination is off by default and must be turned on explicitly. While it
is available, Murmur uses only local macOS Accessibility information to remember
the most recently focused editable field for up to 120 seconds before recording
starts. An accepted recording keeps its verified destination through processing;
a long recording does not expire merely because of its duration. It does not take
screenshots; read transcripts, field contents, or selected text; or send this
routing check to an API or model. For known T3 Code builds, Murmur may locally
enable the app's accessibility tree so the focused field can be identified.

The remembered field is kept only while focus moves to a supported media control.
A recording that starts in a text field also keeps that field if you switch to
another app while speaking, as long as that app positively has something other
than a text field focused.
Before delivery, Murmur verifies the same app, window, field, and insertion point.
Delivering to a recent field may briefly activate that app; Murmur returns to the
app you were in only when it can do so safely.
A selected range in a background field is refused rather than replaced. If a
remembered field changed, expired, or can no longer be verified, no automatic
insertion is attempted and the finished text remains on the clipboard. In every
other case where no field is verified, Murmur uses normal auto-paste, as it
would with Smart destination off; only secure fields (also checked again at
delivery) and media apps without a remembered field stay clipboard-only.

## Vocabulary Settings

`vocabularyEntries` is an array of `{ id, written, aliases, enabled, scope }`. `written` is the canonical surface form used by Whisper prompt bias, the Core ML decoder's word preference (the newest 100 that apply, dictation only) and post-model correction. `aliases` contains exact spoken variants applied locally on every backend. Settings currently creates `{ kind: 'global' }` scopes; typed app/project scopes are selected from the existing immutable dictation context. The legacy `customVocabulary` string is migration-only and is re-derived from enabled global canonical terms. Built-in and scanned developer terms are a separate pool: the global toggle makes that pool available, while a matching Code / technical profile or Local IDE project-context opt-in activates it for a recording. Unmatched apps never receive that pool.

Aliases are limited to 16 per entry and values to 256 characters. Ambiguous aliases, canonical collisions, collisions with built-in spoken formatting phrases, and direct or indirect cycles are rejected atomically.

## Per-App Profiles

`ideContextEnabled` defaults to `false` and must be enabled on the exact matching profile. `ideProjectRoots` persists only the explicit user-selected root strings, trimmed, deduplicated, and capped at four. Filenames, symbols, source snippets, and scan results are memory-only and are not settings fields. The roots therefore remain visible in Settings and in any direct inspection or backup of the existing settings JSON; there is no hidden export path.

`smartFormattingEnabled` is a separate boolean setting, off by default. It enables deterministic list, email/URL, extended Spoken Structure, and bounded same-utterance correction rules for live prose. Missing or malformed persisted values migrate safely to `false`; it is independent of `smartPunctuation`. `smartFormattingOverride` gives profiles the same Default/On/Off choice.

`cliFormattingOverride` uses the immutable recording-start context. `true` enables profile-mode CLI recognition, `false` disables implicit CLI formatting for that app, and `null` keeps conservative automatic recognition. An explicit spoken `command` trigger remains available in every mode.

At recording start, the backend resolves one immutable context using global settings → matching style → matching profile fine-tuning. It also records one Spoken Structure policy: Off, Basic from Spoken formatting, Extended from Smart Formatting, or Union when both are enabled. Settings or focus changes during recording apply only to the next session. Explicit IDE opt-in disables extended Smart Formatting for that recording but retains Basic structure when Spoken formatting remains enabled, and can capture only the matching profile's fresh local index.

## Spoken formatting

`voiceCommandsEnabled` is the global switch for the built-in spoken commands
(`period`, `comma`, `question mark`, `open paren`, `close paren`, `new line`,
`new paragraph`, and `scratch that`). Settings shows it as **Spoken formatting**
under Text & vocabulary → Advanced. The key keeps its old name so existing
settings files carry over. Custom Voice Command pairs (`voiceCommands`) are
retired: the field is dropped when settings load and nothing reads it.

---

## System Settings

| Setting | Type | Default | Valid Options/Range | Description |
|---------|------|---------|-------------------|-------------|
| `microphone` | `string` | `'system_default'` | `'system_default'` or a descriptor `id` from the shared input inventory | Stable audio input ID for recording. On CoreAudio this is the raw device UID, without CPAL's host prefix. Display names are presentation-only. When set to `'system_default'`, the frontend sends `null` and the backend resolves the live system default at recording start. A missing explicit ID fails closed; it never records from another physical microphone. |
| `microphoneIdMigrationComplete` | `boolean` | `true` | `true` / `false` | Durable proof that `microphone` is the System Default sentinel or a stable ID selected/proven against an authoritative inventory. Schema v3 marks old `system_default` values complete without an inventory request. Other old strings remain pending because opaque CoreAudio UIDs cannot be distinguished syntactically from legacy display names. Exact ID membership or one unique display-name match completes migration; ambiguous/missing names remain unresolved. |
| `smartAutoMicrophoneEnabled` | `boolean` | `false` | `true` / `false` | Opt-in capture routing among approved, available inputs. With background checks off, recording needs no prior signal check. With background checks on, the input needs a successful check from the past 120 seconds. The next recording resolves once from the current bounded inventory and freezes its policy and stable ID for the generation. Manual microphone selection disables Auto. |
| `smartAutoProbeEnabled` | `boolean` | `false` | `true` / `false` | Separate consent for bounded idle-only signal checks of approved inputs. Existing and malformed settings default false. Requires Auto routing, no pinned input, and microphone permission already granted. Failed rounds back off and park after three rounds. No transcription, saved audio, or per-device probe record. |
| `smartAutoApprovedDeviceIds` | `string[]` | `[]` | 1–32 inventory descriptor IDs | The only physical microphones Smart Auto may select. Connecting a new microphone never approves it. |
| `smartAutoPreferredDeviceIds` | `string[]` | `[]` | ordered subset of approved IDs | The current verified input is retained. When another input is needed, this order ranks freshly verified eligible candidates before the approved macOS default and deterministic external fallback. |
| `smartAutoAllowContinuity` | `boolean` | `false` | `true` / `false` | Allows an already-approved Continuity Capture microphone. It remains excluded by default. |
| `launchAtLogin` | `boolean` | `false` | `true` / `false` | Whether the app starts automatically on macOS login. Uses `@tauri-apps/plugin-autostart` with `MacosLauncher::LaunchAgent`. On mount, the hook checks the actual OS autostart state and reconciles with the stored setting (handles the case where the user removed the login item from System Settings). |
| `overlayVerticalOffset` | `number` | `0` | Integer `-12` through `12` | Confirmed native overlay fine-tuning in logical points. Settings previews the real window; Cancel restores the baseline, Preview default is transient, and Save or inactive Reset persists. Schema v2 resets offsets from the former broken drag flow once. |
| `overlayPlacement` | `string` | `'notch'` | `'notch'`, `'floating_pill'` | Chooses the Notch island or Floating pill. The floating pill is hidden when idle. |
| `overlayLiveWords` | `boolean` | `true` | `true` / `false` | Shows provisional words during dictation on models that provide partials. The Floating pill displays them inside the pill; the Notch island uses a separate preview. |

---

## Persistence and Migration

On upgrade, startup removes the retired Voice Query store
`query-history/query-history.sqlite3` and Assistant mirror
`assistant/conversations-v1.json`, including only their `-wal`, `-shm`, and
`-journal` companions. These private questions and answers no longer have a
view or deletion UI. Cleanup pins directories, refuses symlink traversal,
never reads or logs content, and warns without blocking startup on failure.
Other app data and remote provider sessions are untouched. Old settings with
these retired fields still load; active dictation and meeting preferences survive.

### Storage

- **Durable copy:** `settings.json` in the per-bundle app data directory, owned by `commands/settings_store.rs`. This is the source of truth: it survives a manual reinstall and WebKit storage eviction, which `localStorage` does not.
- **Cache:** `localStorage` under the key `dictation-settings`, written through on every save so `loadSettings()` stays synchronous — its callers (overlay hooks in particular) read settings during render.
- **Format:** A JSON settings object with `settingsVersion` and, on writes from
  Settings, `launchOnboardingComplete`. The settings write publishes the same
  snapshot to both stores.

Rust bounds the file to 1 MiB and requires a JSON object. The frontend owns
full validation, defaults, and migrations in `lib/settings.ts`. Rust also
reads selected fields for launch and Live words, and can patch individual
fields from overlay quick controls.

### Boot Hydration

Each window entry (`main.tsx`, `overlay.tsx`, `diagnostics.tsx`) awaits `hydrateSettingsFromDisk()` before its first render:

1. Outside Tauri (plain browser, tests) it is a no-op and `localStorage` remains the only store.
2. `load_settings_blob` returns a blob → it is written into `localStorage` verbatim. Disk wins; the cache may be stale or evicted.
3. `load_settings_blob` returns `null` → first run, or an existing install whose settings only ever lived in `localStorage`. A non-null cached blob is migrated to disk via `save_settings_blob`; if neither store has a snapshot, the main window seeds the defaults.
4. Any failure is logged and swallowed. Boot never blocks on the settings store, and `localStorage` stays the fallback for the session.

On the first v2 load, Murmur resets any pre-v2 overlay calibration to zero and
deletes the old standalone `murmur-overlay-vertical-offset` key. Subsequent v2
offsets are integer-clamped to ±12 and remain inside the durable Settings blob.

On the first v3 load, Murmur adds `microphoneIdMigrationComplete`. System
Default is complete immediately. Every other pre-v3 microphone string remains
pending until an available shared inventory proves exact ID membership or a
unique legacy display-name match; stale/unavailable inventory never migrates it.

On the first v6 load, Murmur adds the `smartDestinationEnabled` opt-in as
`false`. Missing and malformed values also fail closed to `false`; only an
explicit persisted boolean `true` enables the feature.

Hydration is idempotent, so each window can run it. The main window alone seeds
fresh defaults and persists migrations of an existing settings snapshot.

### Modes retirement

Murmur used to store reusable Modes (`modes`, `activeModeId`,
`siteModeLookupEnabled`, `browserSiteRules`, and `appProfiles[].modeId`). The
feature is gone. When those keys are present, `lib/legacyModes.ts` folds their
values into the settings that remain. The main window saves the migrated
snapshot without the old keys. If the durable write fails and the older disk
copy is read on a later launch, migration runs again. A document without those
keys is untouched by this migration.

- A profile's mode is its `modeId`, else the global `activeModeId`. An unknown or
  disabled `modeId` folds nothing and does not fall back to the global mode.
  Built-in modes use their fixed table; custom modes use their sanitized values.
- Writing style, auto-paste, cleanup, smart formatting and command formatting
  move into the matching profile field when that profile does not already set it.
  A profile's own value always wins. Duplicate profiles for one app follow the
  retired resolver: the first profile supplies each value it sets.
- A profile bound to a project-context mode that already lists project roots
  keeps context enabled.
- When the global mode was not Everyday, its auto-paste, cleanup, smart
  formatting, language and installed model become the global settings. Profiles
  that were bound to a different mode and left a value to the global setting get
  that value pinned as an override, so they keep behaving as before.
- A model is adopted only when `get_model_runtime_catalog` reports it installed.

Values with no remaining home are dropped: per-mode model and language on a
mode bound to a profile, the vocabulary policy, the global mode's writing style,
command formatting and context for apps without a profile, and the fail-closed
behavior of a profile bound to a missing or disabled mode. The Rust resolver is
covered by an equivalence test that replays committed migrated settings against
the recorded pre-removal outputs for every field that kept a home.

### Saving

`saveSettings()` (and the migration re-persist inside `loadSettings()`) writes `localStorage` synchronously, then calls the durable save without awaiting it. A rejected backend write is logged. The change remains in the current cache, but an older durable copy wins at the next boot if it can be read.

### Corruption

A `settings.json` that is oversized, not UTF-8, not valid JSON, or not a JSON object is renamed to `settings.json.corrupt-<unix-seconds>` and reported as "no settings on disk", so the window falls back to its `localStorage` cache. Corrupt files are never deleted.

### Loading Behavior

`loadSettings()` performs the following:
1. Reads from `localStorage` under `dictation-settings` (seeded from disk at boot).
2. If found, parses as JSON and merges with `DEFAULT_SETTINGS` (stored values override defaults). Legacy comma/newline-separated `customVocabulary` values migrate to enabled global `vocabularyEntries` with no aliases.
3. Applies migration: if `recordingMode` is missing or invalid (including the legacy `'hotkey'` value), resets to `'hold_down'`.
4. Strips the legacy `hotkey` field if present.
5. Validates `model` against the macOS catalog allow-list. Any invalid or removed model (e.g. `moonshine-tiny`, `moonshine-base`) resets to Core ML Parakeet v3. `language` is validated against `LANGUAGE_OPTIONS` the same way.
6. Coerces `smartDestinationEnabled` to `false` unless it is a boolean, sanitizes every structured field — `appProfiles`, `vocabularyEntries`, `codeVocabLastScan` — dropping malformed entries and clamping list lengths so a tampered blob can't reach the Rust side or render bad numbers.
7. Removes fields from deleted features (`hotkey`, `liveTranscriptPreview`, `voiceCommands`).
8. If not found or on parse error, returns `DEFAULT_SETTINGS`.

### Backend Synchronization

When settings change, `useSettings.updateSettings` pushes the following fields to the Rust backend via `configure_dictation`:

| Frontend Field | Backend Field | Sent On Change |
|----------------|--------------|----------------|
| `model` | `model` | Yes |
| `language` | `language` | Yes |
| `autoPaste` | `autoPaste` | Yes |
| `smartDestinationEnabled` | `smartDestinationEnabled` | Yes |
| `autoPasteDelayMs` | `autoPasteDelayMs` | Yes |
| `vadSensitivity` | `vadSensitivity` | Yes |
| `saveTranscript` | `saveTranscript` | Yes |
| `saveAudio` | `saveAudio` | Yes |
| `keepRecordings` | `keepRecordings` | Yes |
| `learnFromEdits` | `learnFromEdits` | Yes |
| `mirrorToNotchPill` | `mirrorToNotchPill` | Yes |
| `outputDir` | `outputDir` | Yes |
| `doubleTapKey` | _(sent via `update_keyboard_key`)_ | Via keyboard hooks |
| `recordingMode` | _(controls which hook is active)_ | Frontend only |
| `hotkeyMissFeedback` | _(controls overlay rejection feedback)_ | Frontend only |
| `dailyWordGoal` | _(Insights display only)_ | Frontend only |
| `showPersonalBests` | _(Insights display only)_ | Frontend only |
| `showDictationHours` | _(Insights display only)_ | Frontend only |
| `showPaceTrend` | _(Insights display only)_ | Frontend only |
| `autoStopSilenceMs` | _(drives the frontend silence detector)_ | Frontend only |
| `smartAutoStopEnabled` | _(gates the frontend's `check_smart_turn` calls)_ | Frontend only |
| `microphone` | _(sent as param to `start_native_recording`)_ | Per recording |
| `launchAtLogin` | _(sent via autostart plugin)_ | Via OS API |
| `overlayVerticalOffset` | _(sent via `set_overlay_vertical_offset`)_ | Frontend/native window only |
| `benchmarkOutputDir` | _(sent as param to `save_benchmark_report` / `open_benchmark_output_folder`)_ | On save/reveal |
| `benchmarkAutoSave` | _(read in the Performance Lab; drives auto-save after each run)_ | Frontend only |

**Optimistic updates with rollback:** If `configure_dictation` fails, the affected settings (including model, language, autoPaste, smartDestinationEnabled, autoPasteDelayMs, and vadSensitivity) revert to their previous values. Similarly, if the autostart toggle fails, `launchAtLogin` reverts. A versioned configure ref prevents stale rollbacks from overwriting newer settings.

---

## Related Durable User Data

History, usage statistics, and the saved theme library are not part of the
`Settings` object, but use the same durable-source/localStorage-cache contract.
On main-window boot, hydration loads `history.json`, `history-trash.json`,
`stats.json`, and `theme-library.json` before React renders. Disk wins over stale caches; when a
durable file is absent, the corresponding existing localStorage blob migrates
to disk once. Failures are isolated per file and never block boot. Theme-library
disk commands are additionally restricted to the main window.

Other localStorage caches and browser-scoped state:

| Key | Purpose | Used By |
|-----|---------|---------|
| `dictation-history` | Synchronous cache for durable `history.json` entries (rolling max 200) | `useHistoryManagement` |
| `dictation-history-trash` | Synchronous cache for durable `history-trash.json` entries (30-day Trash) | `useHistoryManagement` |
| `murmur-appearance` | Versioned appearance mode/theme configuration plus a strictly validated derived light/dark token cache. Independent from `Settings`; imports discard and regenerate revision/cache data. | Main appearance controller (writer/native theme) |
| `murmur-theme-library` | Versioned, revisioned saved-theme collection with stable IDs, supported appearance variants, and local or Open VSX provenance. Mirrored to main-window-only durable `theme-library.json`; bounded to 1 MiB and 128 entries. | Main appearance controller and Appearance Settings |
| `dictation-stats` | Synchronous cache for durable `stats.json` usage aggregates | `lib/stats.ts` |
| `updater-last-check` | Timestamp of last update check | `useAutoUpdater` |
