# Tauri Commands Reference

The API reference covers 184 registered commands from `lib.rs`, grouped by source module under `app/src-tauri/src/`. The frontend calls these commands through `invoke()`.

Parameters are listed with their Rust names; the frontend passes them camelCased (`model_name` → `modelName`). `app_handle` / `state` / `window` injections are omitted — they are supplied by Tauri, not by the caller.

For Rust → frontend events see [events.md](events.md). For the hooks that call these commands see [hooks.md](hooks.md).

---

## Recording and dictation (`commands/recording.rs`)

| Command | Parameters | Returns | Description |
|---------|-----------|---------|-------------|
| `init_dictation` | — | `Result<JSON, String>` | Static `{"type":"initialized","state":"idle"}` marker. |
| `get_status` | — | `Result<JSON, String>` | Current status, model name, and language. |
| `configure_dictation` | `options: JSON` | `Result<JSON, String>` | Pushes settings into `DictationState`: model, language, auto-paste and delay (clamped 10–500), VAD sensitivity (0–100), punctuation, file output, vocabulary entries, the spoken-formatting toggle, app profiles, cleanup/formatting/correction toggles, code-vocab folder, idle timeout. A model change reselects the runtime backend, deferring across an active recording generation. Rejects invalid vocabulary, such as cyclic aliases or an alias that overrides a built-in spoken formatting phrase, without mutating prior state. |
| `report_start_cue_finished` | `recording_id: u64` | — | The main window finished this dictation's start cue, or played none. Releases a pending "Mute speakers while dictating" mute on the output-quieting worker; stale generations are ignored. Fire-and-forget. |
| `start_native_recording` | `device_name: Option<String>`, `smart_auto: Option<SmartAutoRequest>`, `origin: Option<String>`, `gesture_token: Option<String>` | `Result<JSON, String>` | Consumes the originating keyboard gesture token at entry (omitted for toolbar/overlay), then resolves the immutable context, claims the single audio owner, starts model preparation, emits `starting`, and returns `{"type":"recording_starting","state":"starting","recordingId":N}` without waiting for Core Audio. Readiness later emits `recording`. Before any of that, a selected model that is not installed, incomplete, downloading or unsupported is refused with `{"type":"model_unavailable","reason":R,"state":"idle"}` and a `dictation-model-unavailable` event; no recording generation, microphone owner or audio exists. |
| `stop_native_recording` | `stopTrigger?: "hold_release" \| "toggle" \| "overlay" \| "auto_stop" \| "other"` | `Result<JSON, String>` | Cancels a `starting` attempt, or stops a ready capture and runs VAD → inference → transcript transform → delivery. Recordings under 0.3s are discarded. |
| `cancel_native_recording` | `expected_recording_id: Option<u64>` | `Result<(), String>` | With an expected ID, acts only when that generation still owns dictation. Cancels initialization or capture through a brief `recovering` transition to `idle`, or discards a processing run without delivery. Detached audio cleanup continues asynchronously. |
| `cancel_audio_initialization` | `reason: "device_changed"` | `Result<(), String>` | Cancels only a `starting` attempt after the selected microphone changes; a ready recording is left alone. |
| `process_audio` | `audio_data: String` | `Result<JSON, String>` | Runs the full pipeline over base64-encoded 16kHz mono WAV. |
| `transcribe_file` | `file_path: String`, `disk_backed: Option<bool>` | `Result<JSON, String>` | Decodes and transcribes an audio file through the same pipeline with live-only stages skipped. Emits `file-transcription-status-changed`. `disk_backed` (opt-in setting) keeps the decoded audio of files over 5 minutes in private temporary files; see `import_scratch.rs`. |
| `preview_vocabulary_aliases` | `entries`, `text`, `cli_formatting` | `Result<String, String>` | Runs explicit alias resolution (and optional CLI formatting) over sample text in memory. No persistence, no delivery. |
| `scan_code_vocab` | `folder: String`, `scan_id: String` | `Result<VocabScanSummary, String>` | Breadth-first identifier scan of a project folder with throttled progress events. Returns ranked terms, counts, cap state, and whether the result was adopted. |
| `cancel_code_vocab_scan` | `scan_id: String` | `bool` | Cancels only the matching scan. |
| `get_ide_context_status` | `bundle_id: String` | `IdeContextStatus` | Index state for one profile. |
| `refresh_ide_context` | `bundle_id: String` | `Result<IdeContextStatus, String>` | Rebuilds the memory-only index from that profile's opted-in roots. |
| `clear_ide_context` | `bundle_id: String` | `Result<IdeContextStatus, String>` | Drops the in-memory index for that profile. |

## Private dictation capture (`commands/dictation_diagnostics.rs`)

| Command | Parameters | Returns | Description |
|---------|-----------|---------|-------------|
| `arm_next_dictation_diagnostic_capture` | — | `Result<DictationCaptureArmStatusV1, String>` | Main-window-only consent for exact text from the next accepted live dictation. The arm expires after 10 minutes and applies to one recording. |
| `disarm_next_dictation_diagnostic_capture` | — | `Result<DictationCaptureArmStatusV1, String>` | Main-window-only revocation of an unclaimed arm. A recording that already claimed the arm remains active. |
| `get_dictation_diagnostic_capture_status` | — | `Result<DictationCaptureArmStatusV1, String>` | Returns `unarmed`, an armed expiry time, or the recording ID that claimed the arm. Only the main and Diagnostics windows can call it. |
| `list_dictation_diagnostic_captures` | — | `Result<Vec<DictationDiagnosticCaptureSummaryV1>, String>` | Lists the three newest unexpired local captures without returning transcript text. Only the main and Diagnostics windows can call it. |
| `get_dictation_diagnostic_capture` | `capture_id: String` | `Result<Option<DictationDiagnosticCaptureV1>, String>` | Returns one local capture for private review. Only the main and Diagnostics windows can call it. |
| `delete_dictation_diagnostic_capture` | `capture_id: String` | `Result<(), String>` | Deletes one local capture and syncs the capture directory. Only the main and Diagnostics windows can call it. |
| `upload_dictation_diagnostic_capture` | `capture_id: String` | `Result<(), String>` | Sends one selected capture in one in-memory POST with no retry store. The Diagnostics UI asks for separate upload confirmation before calling it. |

## Permissions (`commands/permissions.rs`)

| Command | Parameters | Returns | Description |
|---------|-----------|---------|-------------|
| `check_accessibility_permission` | — | `bool` | `AXIsProcessTrusted()`. A grant seen here is remembered with a build fingerprint (content-free marker) so a missing grant under a different build is recognised as a stale entry. |
| `check_accessibility_restart_needed` | — | `bool` | True only when Accessibility reads as granted but a real Accessibility query from this process (focus detection or the focus proof) returned `kAXErrorAPIDisabled` (-25211) and none has succeeded since. A plain grant never sets it; -25204 (target-app timeout) is ignored. Drives the banner's "Restart Murmur" notice; nothing restarts automatically. |
| `restart_murmur_for_permission` | — | `Result<String, String>` | The notice's "Restart Murmur" action. Refused with an error while dictating, transcribing, in a meeting, previewing, downloading a model (including the smart-turn model) or downloading or installing an update, and outside an installed `.app`; otherwise relaunches once idle (one waiter at a time). Returns `restarting`. |
| `set_update_install_in_progress` | `active: bool` | `()` | Reported by the frontend around `update.download()` and `update.install()` so a permission relaunch cannot interrupt them. |
| `request_accessibility_permission` | — | `Result<String, String>` | One action, one surface: `granted`, `prompted` (macOS dialog is showing, its own button opens System Settings), `opened_settings` (no dialog appeared, so the pane opened), `restarting` (a grant seen under another build is now missing, so the stale entry is reset and Murmur relaunches when idle and asks again), `restart_pending` (reset done, the relaunch waits for current work to finish), `restart_deferred` (stale, but Murmur is busy: only the pane opened, nothing was reset), or `in_progress` (an earlier request is still running). A failed reset falls back to the ordinary prompt-or-pane request. |
| `reset_accessibility_permission` | — | `Result<String, String>` | `tccutil reset Accessibility` for this bundle only, then relaunches Murmur once idle (it waits for the old process to exit), and the new process issues the first prompt itself (a running process is never re-listed by macOS after a reset). Refused with an error while dictating, transcribing or in a meeting, and outside an installed `.app`. Returns `granted`, `restarting`, `restart_pending` or `in_progress`. |
| `check_microphone_permission` | — | `bool` | Whether microphone access is granted. |
| `check_microphone_permission_status` | — | `String` | Fine-grained state (granted / denied / undetermined / restricted) for the onboarding step. |
| `request_microphone_access` | — | `Result<(), String>` | Fires the native in-app prompt via `AVCaptureDevice.requestAccess` from this process (also issued by the audio worker before an attempt that waits on the prompt, so the grant is recorded where the status is read). |
| `request_microphone_permission` | — | `Result<(), String>` | Opens the Microphone privacy pane. |
| `reset_microphone_permission` | — | `Result<String, String>` | `tccutil reset Microphone` for this bundle only, then relaunches Murmur once idle (a running process keeps its cached state); no settings pane. The next dictation asks once. Refused with an error while dictating, transcribing or in a meeting, and outside an installed `.app`. Returns `restarting` or `restart_pending`. |
| `open_system_preferences` | — | `Result<(), String>` | Opens System Settings to the Microphone pane. |
| `open_system_audio_preferences` | — | `Result<(), String>` | Opens Privacy & Security → Screen & System Audio Recording. |
| `get_audio_input_inventory` | — | `Result<AudioInputInventorySnapshot, String>` | Exact-main-window-gated shared schema-v1 snapshot: monotonic `revision`, `available` / `stale` / `unavailable` status, stable-ID/display-name descriptors, actual `defaultInputId`, and a bounded error code. The window gate runs before any inventory read or refresh request. A cold read may wait for the one coalesced startup refresh; it never bypasses active capture ownership. |
| `list_audio_devices` | — | `Result<Vec<AudioDeviceDescriptor>, String>` | Exact-main-window-gated compatibility view over the shared inventory. The gate runs before reading the inventory. Returns descriptors only from an authoritative `available` snapshot; stale/unavailable state fails closed and never enumerates per caller. |

## Meeting capture (`commands/meeting.rs`)

| Command | Parameters | Returns | Description |
|---------|-----------|---------|-------------|
| `start_meeting` | `request: {deviceName?, retainAudio, retentionDays?, maxSessions, suggestionToken?}` | `Result<MeetingSession, String>` | Freezes model/language/punctuation and retention policy, prunes configured history, creates the SQLite session, and starts separate microphone/System Audio capture. Refuses competing audio/model/query owners. An optional suggestion token requires the main window and current native frontmost eligibility under the recording transition lock; Rust consumes the suggestion and saves its Calendar title and attendees before capture starts. |
| `stop_meeting` | — | `Result<(), String>` | Requests capture teardown; the worker must destroy the IOProc, aggregate device, and tap before acknowledging. Pending durable chunks continue through serialized inference. |
| `get_meeting_status` | — | `MeetingRuntimeStatus` | Current generation, session, phase, elapsed time, per-channel activity, and stable failure code. |
| `get_system_audio_permission_status` | — | `SystemAudioPermissionState` | Returns the cached `unknown` / `granted` / `denied` / `unsupported` state without creating a tap. |
| `request_system_audio_permission` | — | `Result<SystemAudioPermissionState, String>` | Explicitly creates one short-lived tap probe, then tears it down and emits the resulting permission state. |
| `get_meeting_store_status` | — | `MeetingStoreStatus` | Store availability, schema version, session count, and pending-segment count. |
| `list_meetings` | `query?`, `offset?`, `limit?` | `Result<MeetingPage, String>` | Bounded newest-first list; a non-empty query searches the title and finalized transcript text through FTS5. |
| `get_meeting` | `id` | `Result<MeetingWorkspace, String>` | One session with optional title, title source, attendees, transcript segments, and speaker labels. |
| `save_meeting_metadata` | `request: {sessionId, title: string \| null, attendees: string[]}` | `Result<MeetingWorkspace, String>` | Main-window-only transactional save of a title and ordered attendee list. Rust assigns `manual` to a non-null title and clears the source with the title. Titles and attendees allow at most 200 characters each, and a meeting allows at most 100 attendees. The command refreshes title search without changing transcript or review data. |
| `rename_meeting_remote_speaker` | `session_id: String`, `speaker_id: u32`, `label: String` | `Result<MeetingWorkspace, String>` | Validates and saves one session-scoped display label for a remote speaker, then returns the updated meeting workspace. Transcript evidence remains unchanged. |
| `save_meeting_review` | `request` | `Result<MeetingWorkspace, String>` | Revision-checks and saves speaker labels only; document edits and new claims are rejected. |
| `get_meeting_review_export` | `id`, `format` | `Result<String, String>` | Renders the meeting transcript for explicit clipboard copy as Markdown, plain text, JSON, SRT, or VTT. |
| `save_meeting_review_export` | `id`, `format`, `path` | `Result<u64, String>` | Renders and atomically saves the same meeting transcript after enforcing the matching `.md`, `.txt`, `.json`, `.srt`, or `.vtt` extension. |
| `open_meeting_export` | `path`, `reveal` | `Result<(), String>` | Main window only. Opens a document or bundle saved by Murmur, or reveals it in Finder. Only the last eight distinct export paths from this process are eligible. Missing, replaced or modified files require a new export. |
| `delete_meeting` | `id` | `Result<(), String>` | Main-window-only move of one inactive session to Trash: the row, segments and chunk audio stay on disk and every read path hides it. Refused while that meeting is active. Invalidates its playback. |
| `list_meeting_trash` | `purgeExpired: bool` | `Result<Vec<TrashedMeeting>, String>` | Main-window-only list of trashed sessions (id, start, deletion time, title and preview), newest deletion first. With `purgeExpired`, first permanently deletes sessions trashed more than 30 days ago. |
| `restore_trashed_meeting` | `id` | `Result<(), String>` | Main-window-only restore of a session trashed within the last 30 days. Records the restore time so count-based pruning treats it as new. |
| `delete_trashed_meeting` | `id` | `Result<(), String>` | Main-window-only permanent deletion of one trashed session, its segments/FTS rows and owned chunk audio. Errors if the session is no longer in Trash. |
| `empty_meeting_trash` | — | `Result<(), String>` | Main-window-only permanent deletion of every trashed session and its owned chunk audio. |
| `delete_all_meetings` | — | `Result<(), String>` | Main-window-only deletion of sessions and owned chunk audio; refused while a meeting is active. Invalidates all playback and preserves database rows if audio cleanup fails. |
| `prune_meetings` | `retentionDays?`, `maxSessions` | `Result<u64, String>` | Main-window-only move to Trash of finished sessions beyond the bounded age/count policy. Trashed sessions do not count toward the limit, and pruning never bypasses Trash. Invalidates playback only for sessions selected; a no-op prune emits nothing. |

## Calendar naming (`commands/meeting_calendar.rs`)

Every Calendar command requires the main window. Permission reads never query
events. Event lookup and application run only after explicit user actions.

| Command | Parameters | Returns | Description |
|---------|-----------|---------|-------------|
| `get_calendar_permission_status` | — | `Result<CalendarPermissionStatus, String>` | Reads native authorization without prompting or creating an event store. Returns `notDetermined`, `granted`, `denied`, `restricted`, or `unsupported`; write-only access maps to `denied`. |
| `request_calendar_permission` | — | `Result<CalendarPermissionStatus, String>` | Explicitly requests full event access on the main thread. Keeps the native store alive through completion. Never fetches events or writes to Calendar. |
| `reset_calendar_permission` | — | `Result<(), String>` | Resets only the running app's Calendar TCC entry with a ten-second process deadline. Does not request permission afterward. |
| `open_calendar_preferences` | — | `Result<(), String>` | Opens Privacy & Security → Calendars. |
| `get_meeting_calendar_events` | `sessionId: String` | `Result<Vec<CalendarEventCandidate>, String>` | Derives a finished session's overlap window from SQLite and queries EventKit off the main thread. Returns at most 100 candidates containing `selectionToken`, `title`, `attendees`, `startMs`, and `endMs`. Retains no cache and applies nothing. |
| `apply_meeting_calendar_event` | `sessionId: String`, `selectionToken: String` | `Result<MeetingWorkspace, String>` | Requeries the stored session window and matches the displayed event's token. Changed or missing details fail without a write. A successful explicit selection saves only title, attendees, and `calendar` source through the shared metadata transaction. |

Lookup accepts session windows up to seven days and gives the worker fifteen
seconds to respond. A timed-out worker retains the single Calendar operation
slot until it returns. Titles and participant names allow 200 characters each,
with at most 100 participants per event. Oversized results fail instead of
silently selecting or truncating details.

## Retained meeting audio (`meeting_audio.rs`)

All three commands require the main window. The manifest carries no transcript,
title, attendee, or filesystem path. Range responses use binary IPC rather
than JSON or base64.

| Command | Parameters | Returns | Description |
|---------|-----------|---------|-------------|
| `get_meeting_audio_manifest` | `sessionId`, `fromMs?`, `channel?: all \| me \| them`, `cursor?: {startMs, segmentId}`, `limit?` | `Result<AudioManifest, String>` | Metadata-only timeline of retained final/failed chunks for a finished session. Defaults to position zero, All, and 128 entries; caps pages at 256. Uses `(startMs, segmentId)` keyset pagination and includes chunks overlapping `fromMs`. The global duration is independent of the selected channel. |
| `read_meeting_audio_range` | `sessionId`, `segmentId`, `offsetBytes`, `lengthBytes` | `Result<binary response, String>` | Revalidates session/segment ownership and retained-audio consent, refuses symlinks and nonregular files, validates mono 16 kHz PCM16 WAV structure, and returns at most 64 KiB. A file may be at most 512 KiB; exact EOF returns an empty response. Busy capture and invalidated reads fail without returning audio. |
| `get_meeting_audio_capture_busy` | — | `Result<bool, String>` | Native playback-admission snapshot for dictation, meeting/recovery, microphone preview/startup checks, and actual capture activity. Performs no Calendar or model-installation probe. |
| `get_meeting_bundle_preview` | `id` | `Result<BundlePreview, String>` | Main-window-only size check for a with-audio export: `audioSegments`, `audioBytes`, `unavailableSegments` (retained rows whose WAV is missing or unreadable), and `maxAudioBytes` (2 GiB). Refused for sessions without retained audio, unfinished sessions, busy capture, or when no audio file is readable. |
| `save_meeting_bundle_export` | `id`, `format`, `path` | `Result<BundleReceipt, String>` | Main-window-only. Atomically writes a `.zip` holding `review.<ext>` (byte-for-byte the document export for `format`), every readable retained WAV as `audio/segment-<id>-<me\|them>.wav` stored without re-encoding, and `manifest.json`. Missing segments are omitted and listed in the manifest (`complete: false`); the receipt returns `bytes`, `includedSegments`, and `omittedSegments`. Audio over 2 GiB, retention off, or no readable audio is refused. |

`AudioManifest` is either `{kind: unavailable, reason: notRetained | notFinished | noAudio}`
or `{kind: available, sessionId, durationMs, chunks, nextCursor}`. Each chunk has
`segmentId`, canonical `channel`, `startMs`, and `endMs`. An empty selected channel
returns an available manifest with no chunks if another channel has retained audio.
Manifest and range calls share two admitted workers; extra concurrent requests fail
instead of forming an unbounded queue.

## Meeting suggestions (`meeting_suggestions.rs`)

Suggestions default off. Enabling requires Calendar permission already granted;
the coordinator never opens a permission dialog. Prompt payloads are transient
and available only to the main window and overlay.

| Command | Parameters | Returns | Description |
|---------|-----------|---------|-------------|
| `configure_meeting_suggestions` | `enabled: bool` | `Result<(), String>` | Main-window-only consent boundary. Enables bounded calendar snapshots and native change observation, or revokes pending workers, clears private event data, and releases the observer store. |
| `get_meeting_suggestion` | — | `Result<Option<MeetingSuggestion>, String>` | Main/overlay-only current prompt with `token`, `title`, `startMs`, and `endMs`. Does not query Calendar; busy or expired prompts return null. |
| `dismiss_meeting_suggestion` | `token: String` | `Result<(), String>` | Main/overlay-only dismissal of the exact prompt. An already dismissed or stale token does nothing. This occurrence stays suppressed for the app runtime, including off/on toggles. |

Accept routes through `start_meeting`; there is no separate capture entry point.

## Microphone input test (`commands/microphone_preview.rs`)

Mutating commands are gated to the main window; the cached Auto status also
serves the local overlay. Preview owns the production audio
supervisor but retains no recording buffer and never enters transcription or
delivery. Live VAD uses only a bounded rolling in-memory window.

| Command | Parameters | Returns | Description |
|---------|-----------|---------|-------------|
| `get_microphone_preview_status` | — | `MicrophonePreviewStatus` | Returns the current generation-aware lifecycle snapshot or retained terminal error. |
| `verify_microphone_preview_signal` | `preview_id: u64` | `Result<SignalVerificationResult, String>` | Main-window-only five-second signal check on an already active preview. Returns `verified`, `no_pcm`, `insufficient_signal`, or `interrupted`. Never starts capture or changes inputs. Enforces ten seconds between checks on that preview. |
| `get_smart_auto_microphone_status` | `smart_auto: SmartAutoRequest` | `SmartAutoStatus` | Read-only cached next-capture decision. The request includes `requireRecentSignal`, derived from the background-check setting. Returns `ready` with `deviceId`, content-free `reason`, and nullable `validForMs` (null means no recent signal evidence); `probing` with local `deviceId`, `phase`, and `remainingMs`; or `blocked` with an actionable message and nullable `retryAfterMs`. Does not enumerate, open a microphone, commit selection, or refresh evidence. Device identity stays in local UI IPC. |
| `configure_smart_auto_probe` | `policy: JSON` | `Result<u64, String>` | Main-window-only ordered consent writer. Accepts `{enabled:false}` or `{enabled:true,request:SmartAutoRequest}` and returns the policy generation. Revokes in-flight permits before validation; malformed policy disables checks. Separate from dictation configuration. |
| `retry_smart_auto_probe` | none | `Result<u64, String>` | Main-window-only request for another bounded candidate round under the current enabled policy. Returns its generation. Preserves cooldown/backoff, refuses while a check is active, and never opens a permission prompt. |
| `start_microphone_preview` | `device_id: String`, `vad_sensitivity: u32` | `Result<MicrophonePreviewStatus, String>` | Claims a monotonic Preview owner with the current live-VAD sensitivity, returns its Connecting status immediately, and starts the selected stable device ID asynchronously so startup can be cancelled. `system_default` is the only value normalized to the live default. Refuses competing capture and benchmark owners. |
| `update_microphone_preview_vad_sensitivity` | `preview_id: u64`, `vad_sensitivity: u32` | `Result<bool, String>` | Updates only the exact active preview generation, clamps sensitivity to 0–100, and invalidates an in-flight decision from the previous slider value. |
| `stop_microphone_preview` | `preview_id: u64` | `Result<MicrophonePreviewStatus, String>` | Stops only the exact generation and waits for joined-worker `Idle`; a timeout blocks device reopening. |
| `cancel_microphone_preview` | `preview_id?: u64` | `Result<bool, String>` | Best-effort exact-owner cleanup for page/window teardown. An omitted ID resolves the active preview before cancellation and is a no-op when none exists. |

## Optional integrations (`commands/integrations.rs`)

| Command | Parameters | Returns | Description |
|---------|-----------|---------|-------------|
| `is_notchpill_installed` | — | `bool` | Uses macOS Launch Services to find NotchPill by bundle identifier; always `false` on other platforms. |

## Keyboard (`commands/keyboard.rs`)

| Command | Parameters | Returns | Description |
|---------|-----------|---------|-------------|
| `start_keyboard_listener` | `hotkey: String`, `mode: String` | `Result<(), String>` | Synchronizes Rust-owned listener registration in `hold_down`, `double_tap`, or `both`; identical registration preserves detector state and reuses a thread prepared by native setup. Validates mode and that the key id may start dictation (modifiers, Fn, F1–F24, arrows, non-text raw keycodes; see `keyboard/key_ids.rs`); requires Accessibility. |
| `stop_keyboard_listener` | — | `()` | Stops processing key events; the thread stays alive. |
| `update_keyboard_key` | `hotkey: String` | `Result<(), String>` | Validates and changes the trigger key at runtime. Emits `hold-down-stop` if the old key was held, so no recording is stranded. |
| `set_fn_capture_input` | `deviceName: Option<String>`, `smartAuto: Option<SmartAutoRequest>` | `Result<(), String>` | Mirrors the microphone the next dictation will request, so Fn / Globe key-down capture opens the same input. At most one argument may be set; an empty, oversized (>4096 bytes), or NUL-containing device id is rejected. Never logged. |
| `set_keyboard_recording` | `recording: bool` | `()` | Syncs recording state into the double-tap detector. |
| `set_app_disabled` | `disabled: bool` | `Result<(), String>` | Global disable/enable. Mirrors state to the tray check item and emits `app-disabled-changed`. |
| `get_app_disabled` | — | `bool` | Current global-disable state. |
| `set_paste_last_shortcut` | `shortcut: Option<String>` | `Result<(), String>` | Arms the global Paste Last chord (`[ctrl+][alt+][shift+][cmd+]<key>`, legacy `command_*_v` ids accepted) on the shared rdev listener, or disarms it for `null`. Modifier classes match exactly. Refuses chords without Command, Option or Control and plain-Command chords macOS or Murmur own. Arming requires Accessibility; a refused id keeps the previous chord. |
| `begin_key_capture` | `kind: "trigger" \| "shortcut"` | `Result<u64, String>` | Starts press-to-set recording and returns its token. Until it ends, every key event goes only to the capture. Abandons a half-finished dictation gesture first (emitting `hold-down-stop` for a held key). Result arrives as `key-capture`; requires Accessibility. |
| `cancel_key_capture` | `token: u64` | `()` | Ends that capture without a result; a stale token is a no-op. |

## Lid state (`lid_watch.rs`)

| Command | Parameters | Returns | Description |
|---------|-----------|---------|-------------|
| `get_lid_state` | — | `"open" \| "closed" \| "unknown"` | The MacBook lid from `AppleClamshellState`; `unknown` on Macs without a lid or when it cannot be read. Later changes arrive as `lid-state-changed`. |

## Delivery recovery (`delivery_recovery.rs`)

| Command | Parameters | Returns | Description |
|---------|-----------|---------|-------------|
| `retry_last_delivery` | — | `Result<RetryResult, String>` | Re-delivers the latest process-memory final text through the normal secure injector. Returns explicit `auto_pasted`, `clipboard_only`, `empty`, `busy`, or `failed` feedback without recording, retranscription, History, statistics, or learning changes. |

## Smart Auto-Stop (`commands/smart_turn.rs`)

| Command | Parameters | Returns | Description |
|---------|-----------|---------|-------------|
| `smart_turn_model_status` | — | `SmartTurnModelStatus` | `{state, sizeBytes}` for the pinned Smart Turn v3.2 model: `notDownloaded`, `downloading`, or `ready`. |
| `download_smart_turn_model` | — | `Result<(), String>` | User-initiated. Streams the pinned ONNX file to a `.partial`, hashes while streaming, fsyncs, then atomically publishes under its SHA-256 directory. Exact size and hash are enforced. |
| `remove_smart_turn_model` | — | `Result<(), String>` | Drops the loaded session, then deletes the hash directory and any partial. |
| `check_smart_turn` | — | `Result<SmartTurnCheckResult, String>` | Scores whether the in-flight dictation's speaker has finished: peeks the last 8 s at 16 kHz (capture keeps running) and runs the model on a blocking worker. Tagged `outcome`: `scored` (`recordingId`, `probability`, `inferenceMs`), `notRecording`, `tooShort`, or `unavailable` (`reason`: `not_installed`, `busy`, `load_failed`, `inference_failed`). Nothing is persisted. |

## Streaming speech detection (`commands/streaming_vad.rs`)

| Command | Parameters | Returns | Description |
|---------|-----------|---------|-------------|
| `streaming_vad_model_status` | — | `ModelStatus` | `{state, sizeBytes, error?}` for the pinned Silero VAD v5.1.2 ONNX model: `notDownloaded`, `downloading`, `ready` or `failed` (`error` is a short message). A right-size file counts as `ready` until it is verified at first load. |
| `download_streaming_vad_model` | — | `Result<(), String>` | User-initiated only (the setting toggle or Download/Retry); starting a recording never calls it. Uses the shared resumable `model_download::transfer`, verifies size and SHA-256, publishes atomically under its hash directory, and deletes a file whose hash does not match. |
| `remove_streaming_vad_model` | — | `Result<(), String>` | Drops the loaded session (never while holding dictation state), then deletes the hash directory and any partial. |

## Models (`commands/models.rs`)

| Command | Parameters | Returns | Description |
|---------|-----------|---------|-------------|
| `check_model_exists` | — | `bool` | Whether any transcription model is installed (drives first-launch routing). |
| `check_specific_model_exists` | `model_name: String` | `Result<bool, String>` | Whether a named model is on disk. Path-traversal protected. Runs on the blocking pool; the speaker-model answer comes from the cached verification verdict. |
| `get_model_runtime_catalog` | — | `Result<Vec<ModelRuntimeSnapshot>, String>` | Every catalog entry with backend, accelerator, capabilities, platform support, install state, and lifecycle state. Runs on the blocking pool. |
| `get_model_runtime_status` | `model_name: String` | `Result<ModelRuntimeSnapshot, String>` | Snapshot for one model. Unknown identifiers error. |
| `get_model_hardware_guidance` | — | `ModelHardwareGuidance` | Read-once Apple chip tier and physical-memory guidance for model pickers, including the recommended model, presentation-only model-memory budget, and warned catalog identifiers. It does not select, install, load, unload, or hide models. |
| `get_diarization_model_status` | — | `Result<ModelStatus, String>` | Platform support, install activity, installed state, and total bytes for the pinned local speaker models. Runs on the blocking pool. The installed verdict hashes the files once, then is reused while every file's size, modification time and inode change time are unchanged; download and removal invalidate it. |
| `remove_model` | `model_name: String` | `Result<(), String>` | Removes only the exact managed catalog artifact (or documented FluidAudio v3 cache); refuses selected/active models, recording/transcription, concurrent model work, downloads, symbolic links, and external Whisper copies. Publishes NotInstalled immediately. |
| `download_model` | `model_name: String`, `request_id: Option<String>`, `resumable_coreml: Option<bool>` | `Result<(), String>` | Owned single-flight install with disk preflight, idle-bounded resumable HTTP transfers, cancellable extraction/Core ML worker, atomic publication, and Silero VAD co-download. Optional caller request ID correlates progress and cancellation. `resumable_coreml` (opt-in setting) downloads the Core ML files with per-file resume and SHA-256 checks; the worker then only loads them. |
| `cancel_model_download` | `model_name: String`, `request_id: String` | `Result<(), String>` | Cancels only that install owner, including a pending lock wait; waits for active work and confirmed Core ML termination before returning. Safe HTTP partials and complete archives are retained for Retry. |
| `remove_diarization_model` | — | `Result<(), String>` | Cancels active diarization work, waits for model-use ownership, and removes the installed speaker-model directory after acquiring the shared model-cache lease. |

## Appearance file transport (`commands/theme.rs`)

These commands are strictly gated to the main webview. The native dialog
plugin selects a path; these commands perform only bounded transport. Theme
schema validation, preview, resolution, and cache generation stay in the
frontend.

| Command | Parameters | Returns | Description |
|---------|-----------|---------|-------------|
| `read_theme_file` | `path: String` | `Result<String, String>` | Reads at most 256 KiB of UTF-8 from a regular, non-symlink file, enough for bounded VS Code JSON/JSONC themes and vocabulary import files. Returns clear errors for invalid paths, oversized files, invalid UTF-8, and I/O failure. |
| `write_theme_file` | `path: String`, `contents: String` | `Result<(), String>` | Rejects content over 64 KiB and symlink/non-regular destinations, writes and fsyncs a unique sibling temporary file, atomically renames it over the destination, then syncs the parent directory. New Unix files use mode `0600`; replacements preserve the existing regular target's permissions. A failed write/publish cleans the temporary file and preserves an existing target. |

## Performance Lab (`commands/benchmark.rs`)

| Command | Parameters | Returns | Description |
|---------|-----------|---------|-------------|
| `get_benchmark_models` | — | `Vec<BenchmarkModel>` | Installed models eligible for benchmarking. |
| `get_benchmark_activity` | — | `BenchmarkActivity` | Whether a run is active, for busy-state isolation against dictation and transform. |
| `run_benchmark` | `request: BenchmarkRequest` | `Result<BenchmarkReport, String>` | Runs the selected models over the fixture corpus, emitting `benchmark-progress`. Reports raw, normalized, and delivered WER plus latency, realtime factor, and memory, with privacy-safe environment/corpus/execution metadata. |
| `cancel_benchmark` | — | `bool` | Cancels the active run. |
| `save_benchmark_report` | `report_json`, `output_dir`, `file_name` | `Result<String, String>` | Writes a report as `benchmark-<version>-<machine>-<createdAt>.json`. |
| `open_benchmark_output_folder` | `output_dir: String` | `Result<(), String>` | Reveals the report folder in Finder. |
| `run_microphone_startup_benchmark` | `request: MicrophoneStartupBenchmarkRequest {runId, deviceId, cycles}` | `Result<MicrophoneStartupBenchmarkReport, String>` | Main-window-only bounded production-capture startup diagnostic (1–10 cycles). Uses an exact `MicrophoneBenchmark` owner, preserves the immutable production backend order without training or persisting its per-device backend memo, emits correlated progress, retains no PCM, and resolves only after post-join Idle. |
| `cancel_microphone_startup_benchmark` | `run_id: String` | `Result<bool, String>` | Cancels only the matching microphone benchmark UUID. Returns false for no owner or a stale run ID and waits through the run command for confirmed teardown. |
| `save_microphone_startup_benchmark_report` | `report: MicrophoneStartupBenchmarkReport`, `output_dir: String` | `Result<String, String>` | Main-window-only typed export. Revalidates the exact schema/cross-fields and 128 KiB cap, then writes `murmur-microphone-startup-<UTC timestamp>-<run UUID>.json` without accepting a caller-controlled filename. |

## Performance diagnostics (`commands/performance.rs`)

| Command | Parameters | Returns | Description |
|---------|-----------|---------|-------------|
| `list_performance_runs` | `limit: Option<u32>` | `Result<PerformanceRunListV1, String>` | Completed runs, newest first (cap 200). Runs on the blocking pool. |
| `get_performance_run` | `run_id: String` | `Result<Option<PerformanceRunV1>, String>` | One run with stage timings, warm state, RSS deltas, and transform follow-ups. |
| `get_performance_resource_window` | — | `Result<Vec<ResourceSampleV1>, String>` | The rolling CPU/memory sample window (cap 600). Runs on the blocking pool. |
| `get_performance_store_health` | — | `Result<PerformanceStoreHealthV1, String>` | Main/Diagnostics-window-only content-free store availability, skipped-run count, last bounded failure/recovery evidence, and recommended local action. |
| `recover_performance_store` | `allow_reinitialize: bool` | `Result<PerformanceStoreHealthV1, String>` | Main/Diagnostics-window-only explicit reopen/check. Quarantine/reinitialize additionally requires confirmed caller intent plus fresh corruption or invalid-record evidence; a healthy database is never deleted. |
| `get_capture_health_history` | — | `CaptureHealthHistoryV1` | The 20 newest finalized dictation startup observations. Each contains only `startupMs`, `usedFallback`, and an optional allowlisted fallback backend enum. |
| `clear_performance_diagnostics` | — | `Result<(), String>` | Deletes local run history, samples, and capture-startup observations; emits `performance-diagnostics-cleared`. |
| `show_diagnostics_window` | `tab: String` | `Result<(), String>` | Builds the Diagnostics window if it is not open, shows and focuses it, and selects one of its exact allowlisted tabs. The request is retained in Rust with an increasing sequence number and emitted as `diagnostics-tab-requested`. |
| `get_requested_diagnostics_tab` | — | `Option<DiagnosticsTabRequest>` | The newest tab request `{tab, seq}`, for a Diagnostics page that subscribed after it was emitted. Only the Diagnostics window gets an answer. |

## Logging (`commands/logging.rs`)

| Command | Parameters | Returns | Description |
|---------|-----------|---------|-------------|
| `get_log_contents` | `lines: usize` | `String` | Last N lines of the pretty log file. |
| `clear_logs` | — | `Result<(), String>` | Removes log files (including rotated and JSONL variants) and clears the ring buffer. |
| `log_frontend` | `level`, `event_code: String`, `updater_version: Option<String>`, `updater_selection: Option<String>` | `()` | Logs a content-free frontend event with an allowlisted code; any other code is dropped. Updater codes carry a validated version and selection. The main hydration code records native monotonic launch time once. |

## Main-thread watch (`commands/main_thread_watch.rs`)

| Command | Parameters | Returns | Description |
|---------|-----------|---------|-------------|
| `get_main_thread_watch_status` | — | `MainThreadWatchStatus` | `{setting, runningThisLaunch, forcedByEnv, seq}`: the saved Diagnostics setting, whether the watch is running in this launch (fixed for the process), whether `MURMUR_MAIN_THREAD_WATCH` arms it, and a sequence number that grows with every change. Taken under the same lock a change holds, so it is one coherent snapshot. Only the `main` and `diagnostics` windows may call it. |
| `set_main_thread_watch_armed` | `armed: bool` | `MainThreadWatchStatus` | Saves the setting to `main-thread-watch.json` in the app data directory (atomic write) and broadcasts the new status as `main-thread-watch-status` to the `main` and `diagnostics` windows. It does not start or stop the watch: that is decided only at launch, so a change takes effect after a restart. Changes are serialized with status reads, and a failed write changes and publishes nothing. Only those two windows may call it. |

## Export (`commands/export.rs`)

| Command | Parameters | Returns | Description |
|---------|-----------|---------|-------------|
| `save_text_export` | `path: String`, `contents: String` | `Result<u64, String>` | Writes a user-authored text export to a path chosen in the native save dialog, returning bytes written. Refuses relative paths, directories, dotfiles, missing parents, extensions outside `.json`/`.md`/`.txt`/`.srt`/`.vtt`, and payloads over 8 MB. The write is atomic (temp sibling, then rename). |

## Durable frontend data store (`commands/settings_store.rs`)

The durable home for frontend-owned settings, bounded transcript history,
usage statistics, and the saved theme library under the per-bundle app data directory. Blobs are opaque to
Rust: only their size and top-level JSON container are checked, so schema and
migration rules stay in TypeScript. Writes are atomic, serialized, and created
with owner-only permissions on Unix; rejected files are quarantined locally
without logging their content.

| Command | Parameters | Returns | Description |
|---------|-----------|---------|-------------|
| `load_settings_blob` | — | `Result<Option<String>, String>` | Reads `settings.json` on the blocking pool without the writer lock (a rejected file is quarantined under the lock only if the path still names the rejected file, so a read never quarantines a file a writer just published), creating the directory if needed. `None` when the file is absent, or when it was over 1 MiB, not UTF-8, not valid JSON, or not a JSON object — those are renamed to `settings.json.corrupt-<unix-seconds>` and never deleted, so the caller falls back to its localStorage cache. `Err` is reserved for filesystem failures. |
| `save_settings_blob` | `blob: String` | `Result<(), String>` | Refuses anything over 1 MiB or not a JSON object, then publishes atomically (temp sibling, then rename). Concurrent writers (main and overlay windows) are serialized; a failed write removes the temp file and preserves the previous settings. |
| `patch_overlay_setting` | `field: "autoPaste" or "disabled", value: bool` | `Result<String, String>` | Overlay-only atomic merge of one owned field into the latest durable settings. Returns the committed document and notifies main without a full-cache echo. |
| `load_history_blob` | — | `Result<Option<String>, String>` | Reads `history.json` on the blocking pool without the writer lock; a rejected file is quarantined only if it is still the file that was rejected. `None` means absent or quarantined; the 8 MiB JSON-array bound is checked before returning content. |
| `save_history_blob` | `blob: String` | `Result<(), String>` | Atomically publishes a history JSON array up to 8 MiB. |
| `clear_history_blob` | — | `Result<(), String>` | Idempotently removes `history.json` without touching settings or stats. |
| `get_kept_recordings_summary` | — | `Result<{ count, bytes }, String>` | Main-window-only size of the opt-in `kept-recordings` store, counted on the blocking pool. |
| `delete_kept_recordings` | — | `Result<(), String>` | Main-window-only deletion of every kept recording. A dictation delivered before the call is not written afterwards. |
| `take_learned_spellings` | — | `Result<Array<{ heard, written }>, String>` | Main-window-only handover of spellings the user corrected three times in a row (`learnFromEdits`). Each one is returned once; the frontend saves it as an alias. The `learned-spellings-ready` event says when to call it. |
| `load_history_trash_blob` | — | `Result<Option<String>, String>` | Reads `history-trash.json` (deleted dictations kept for 30 days) under the same rules as `load_history_blob`, with a 64 MiB JSON-array bound. |
| `save_history_trash_blob` | `blob: String` | `Result<(), String>` | Atomically publishes the dictation Trash JSON array up to 64 MiB. |
| `clear_history_trash_blob` | — | `Result<(), String>` | Idempotently removes `history-trash.json`. |
| `commit_history` | `history: String`, `trash: String` | `Result<(), String>` | Publishes `history.json` and `history-trash.json` together: both are staged, a commit marker is written, then both are moved into place, so a delete or restore never leaves an entry in both files or in neither after a crash. |
| `load_stats_blob` | — | `Result<Option<String>, String>` | Reads `stats.json` on the blocking pool without the writer lock; a rejected file is quarantined only if it is still the file that was rejected. `None` means absent or quarantined; the 1 MiB JSON-object bound is checked before returning content. |
| `save_stats_blob` | `blob: String` | `Result<(), String>` | Atomically publishes a statistics JSON object up to 1 MiB. |
| `clear_stats_blob` | — | `Result<(), String>` | Idempotently removes `stats.json` without touching settings or history. |
| `load_theme_library_blob` | — | `Result<Option<String>, String>` | Main-window-only read of `theme-library.json`. `None` means absent or quarantined; the 1 MiB JSON-object boundary is enforced before content reaches the renderer. |
| `save_theme_library_blob` | `blob: String` | `Result<(), String>` | Main-window-only atomic publish of a theme-library JSON object up to 1 MiB. Rust treats the schema as opaque; TypeScript validates every entry and revision. |
| `clear_theme_library_blob` | — | `Result<(), String>` | Main-window-only, idempotent removal of `theme-library.json`, independent of settings, history, stats, and the active appearance cache. |

## Overlay (`commands/overlay.rs`)

| Command | Parameters | Returns | Description |
|---------|-----------|---------|-------------|
| `get_overlay_geometry` | `content?: OverlayContent` | `OverlayGeometry` | Current native activity/placement/content contract from `geometry_for_layout()`, including mandatory island metrics. Never null; a 185pt pretend notch substitutes on flat/unmeasured displays. |
| `overlay_pointer_sample` | — | `Option<OverlayPointerSample>` | Hover-poller reading from the `overlay` webview only: `{windowX, windowY, cursorX, cursorY}` in logical points (overlay frame origin and global cursor). `null` while the applied frame is unknown. `async`, so it runs off the main thread and never waits for it. |
| `show_overlay` | — | `Result<(), String>` | Shows the overlay at its current position and re-enables mouse events (disabled by `focusable:false`); it deliberately does not reset an in-progress calibration preview. |
| `hide_overlay` | — | `Result<(), String>` | Hides the overlay. |
| `set_overlay_expanded` | `expanded: bool`, `content?: OverlayContent`, `activity?: OverlayActivity`, `placement?: OverlayPlacement`, `pill_size?: OverlayPillSize`, `defer_shrink?: bool` | `Result<AppliedSurface, String>` | Single acknowledged native surface writer. Applies layout on the main thread, publishes target `overlay-surface-changed` after successful setters, and returns actual bounds. `defer_shrink` retains larger old bounds during contraction; a later exact request releases the temporary hit area. Activity is idle/recording/processing; placement is notch/floating_pill (legacy `below_menu_bar` deserializes as the pill). `pill_size` is compact (120×34pt, Live Words off), words (224×34pt, the word wheel) or warning (256×34pt, a speech-model cue) and only affects the floating pill. |
| `set_overlay_vertical_offset` | `offset: f64` | `Result<AppliedOverlayPosition, String>` | Clamps calibration to the current display/window's effective range within ±12 logical points, moves the native overlay, retains the session offset across native placement refreshes, and returns requested/applied offsets plus effective bounds. Durable persistence still occurs only on Save and inactive Reset. |
| `show_main_window` | — | `Result<(), String>` | Shows and focuses the main window — used by the overlay's gear button instead of granting the overlay broad window permissions. |

## Dictation owner (`dictation_owner.rs`)

Exactly one page runs the dictation hooks: `main` while it exists, the overlay
page after a closed `main` window is released. See
[ARCHITECTURE.md](../ARCHITECTURE.md#five-window-architecture).

| Command | Parameters | Returns | Description |
|---------|-----------|---------|-------------|
| `main_page_boot` | — | `{resumed: bool, visible: bool}` | Asked by `main` before hydration. `resumed` means the window was rebuilt, so native state is already configured and the page must claim ownership instead of initializing it. |
| `claim_dictation_owner` | — | `Result<{status, holding}, String>` | Starts a handoff to the calling page and waits up to a bounded time for the current owner to save and yield. `main` may always claim; the overlay only while a closed, releasable `main` is idle. Hotkey signals and completions that arrive meanwhile are held for the new owner. A closed `main` is destroyed once the overlay owns dictation. |
| `dictation_owner_yielded` | `handoff: u64`, `completed: Vec<u64>` | `()` | The old owner has settled its writes and stopped. `completed` lists the recordings it already saved, so none is delivered twice. |
| `dictation_owner_listening` | — | `()` | The new owner registered its listeners. Delivers what was held, in order. |
| `overlay_owns_dictation` | — | `bool` | Asked by the overlay page when it loads, so a reloaded page takes its role back. |
| `forward_to_main` | `event: String`, `payload: JSON` | `Result<(), String>` | Delivers `open-settings`, `accept-meeting-suggestion` or `check-for-updates-requested` to `main`, rebuilding the page first when it was released. Any other event name is refused. |
| `wake_main_window` | — | `()` | Loads `main` hidden, for work that is due while it is closed. |
| `set_main_window_releasable` | `releasable: bool` | `()` | Main-window-only. Reports whether the page still has work of its own (downloads, file queue, meeting, setup, a pending update). A page that has not said so is never released. |

## Overlay material (`commands/overlay_material.rs`)

| Command | Parameters | Returns | Description |
|---------|-----------|---------|-------------|
| `set_overlay_material` | `shown: bool`, `expanded: bool`, `content?: OverlayContent`, `floating: bool`, `pill_w?: f64` | `Result<bool, String>` | Places the floating pill's Bezel material (`NSVisualEffectView` HUD blur plus tint) behind the overlay webview, clipped to the capsule or expanded card that Rust derives from its own geometry (`pill_w` narrows the collapsed capsule to hug Live Words, clamped to the window width, and a width-only change animates on the 420ms fit curve), and lifts the Live Words material with it. Semantic state only; all view mutations run on the main thread. `floating: false` removes both materials. Returns whether the overlay material is installed (always `false` off macOS). |
| `set_live_words_material` | `width: f64`, `height: f64` | `Result<bool, String>` | Clips the Live Words window's Bezel material to the card's laid-out size; Rust owns its position and lift. A zero size fades it out. Removes it unless the pill placement is active. Returns whether it is installed. |

## Dictation preview (`commands/dictation_preview.rs`)

| Command | Parameters | Returns | Description |
|---------|-----------|---------|-------------|
| `show_dictation_preview` | `recording_id: u64` | `Result<(), String>` | Accepts calls only from the `dictation-preview` webview after it renders non-empty text. Refuses zero, stale, cancelled, or non-recording generations before Rust shows the non-activating native window. |

## Frontmost apps (`frontmost.rs`)

| Command | Parameters | Returns | Description |
|---------|-----------|---------|-------------|
| `list_running_applications` | — | `Vec<RunningApplication>` | Bounded memory-only list of running apps (bundle ID + name) for the per-app profile picker. Empty on non-macOS. |

## Tray (`commands/tray.rs`)

| Command | Parameters | Returns | Description |
|---------|-----------|---------|-------------|
| `update_tray_icon` | `_icon_state: String` | `Result<(), String>` | No-op; the tray icon is always the static waveform template image, tinted by macOS to match the menu bar. Retained for API compatibility. |
| `set_tray_update_available` | `version: Option<String>` | `Result<(), String>` | Changes the native menu item between `Check for Updates…` and a bounded, validated `Update Murmur to vX.Y.Z…` label. |

## Updater (`commands/updater.rs`)

| Command | Parameters | Returns | Description |
|---------|-----------|---------|-------------|
| `get_update_install_environment` | — | `Result<{ appTranslocated: bool }, String>` | Reports whether Gatekeeper launched the current executable through its read-only `AppTranslocation` mount. Does not expose the executable path and fails closed if the current executable cannot be resolved. |
| `updater_canary` | `request: { action: "read" | "write", result?: JSON }` | `Result<{ path: string | null, result: JSON | null }, String>` | Reads the opt-in `MURMUR_UPDATER_CANARY` result path or atomically writes the app's canary result. With no environment marker, returns an inert state. |

## Telemetry (`telemetry.rs`)

| Command | Parameters | Returns | Description |
|---------|-----------|---------|-------------|
| `get_event_history` | — | `Vec<AppEvent>` | The in-memory ring buffer (up to 500 events). |
| `clear_event_history` | — | `()` | Clears the ring buffer. Does not delete the JSONL file. |

## Resource monitor (`resource_monitor.rs`)

| Command | Parameters | Returns | Description |
|---------|-----------|---------|-------------|
| `get_resource_usage` | — | `ResourceSampleV1` | Current CPU percentage, process RSS, and separated Rust-heap / FFI-heap figures (the custom malloc zone keeps whisper.cpp's allocations out of the Rust total). |

## Workspace window lifecycle (`window_state.rs`)

| Command | Parameters | Returns | Description |
|---------|-----------|---------|-------------|
| `sync_window_chrome` | `background: String`, `header_height: f64`, `zoom: f64`, `ready: bool` | `Result<(), String>` | Main/Diagnostics only. Applies an opaque resolved hex background, CSS-measured header height and page zoom (0.5–2), positions native traffic lights on the main thread, and reveals main once after first paint. Diagnostics readiness never opens it. |
