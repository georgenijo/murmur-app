# Tauri Events Reference

Every event emitted from the Rust backend to the frontend via Tauri's event system, plus the window-to-window events the frontend emits itself. The frontend subscribes with `listen()` from `@tauri-apps/api/event`.

For commands see [commands.md](commands.md). For the hooks that consume these events see [hooks.md](hooks.md).

---

## Recording and transcription

| Event | Payload | Source | When it fires | Listeners |
|-------|---------|--------|---------------|-----------|
| `audio-level` | `f32` (RMS 0.0–1.0) | `audio.rs` | Continuously during capture, `emit_to("main")` at up to ~60/s (16ms minimum gap). The raw stream Stop on Silence and the recording bar were written against, rounded to 5 significant bits (`audio_level.rs`): WebKit retains every distinct event script, so unrounded levels leak. | Main window (`useRecordingState`, `useSilenceAutoStop`, the corpus recorder). |
| `overlay-audio-level` | `f32` (RMS 0.0–1.0, peak-held) | `audio.rs` | Continuously during capture, `emit_to("overlay")` at up to ~30/s, carrying the loudest level since the last emit, rounded like `audio-level`. Its own name because a frontend `listen()` receives every emission of its event name regardless of the `emit_to` label: sharing `audio-level` would deliver both streams to each window. | Overlay (`useWaveform`). |
| `audio-input-inventory-changed` | `AudioInputInventorySnapshot {schemaVersion: 2, revision, status, devices, defaultInputId, lidState, errorCode}` | `audio_inventory.rs` | Targeted to the main and overlay windows after a passive-worker invalidation, startup refresh, or five-minute fallback refresh materially changes topology, default input, availability, or error state. Device metadata records native transport, connectivity, and input capability; it never derives a class from a label. Unchanged refreshes emit nothing; a refresh requested during capture is coalesced until joined-worker `Idle`. Labels and stable IDs remain local. | `useAudioInputInventory`; Settings, overlay, settings migration, and the corpus recorder consume its validated snapshot. |
| `microphone-preview-level` | `{previewId, rms, peak, classification}` | `audio.rs` | Targeted to the main window at display rate while the exact Preview owner is active. Samples are aggregated between emissions; classification is `no_signal`, `too_quiet`, `signal_detected`, or `clipping`. Preview never emits `audio-level`. | Settings (`MicrophoneInputTest`, requestAnimationFrame direct DOM updates). |
| `microphone-preview-vad` | `{previewId, sensitivity, decision}` | `microphone_preview.rs` | When the actual Silero VAD decision changes for the exact Preview generation. A bounded trailing window is analyzed off the capture thread at most every 400 ms. Decision is `speech_detected`, `no_speech`, or `unavailable`; results from older slider revisions are discarded. | Settings (`MicrophoneInputTest`). |
| `microphone-preview-status` | `{previewId, state, stillConnecting, errorKind, message}` | `commands/microphone_preview.rs` | On generation-aware preview transitions: connecting, active, stopping, error, and joined-worker idle. Terminal errors retain a message with null ownership. | Settings (`MicrophoneInputTest`). |
| `smart-auto-microphone-changed` | `null` | `audio_inventory.rs`, `smart_auto_probe.rs` | Content-free broadcast after evidence, selection, failure, sleep/wake, inventory, probe-policy, or probe-phase changes. Consumers reread the cached decision. No device IDs, labels, or audio enter this event. | Settings and overlay (`useSmartAutoMicrophoneStatus`). |
| `recording-status-changed` | `string` — `"idle"` \| `"starting"` \| `"recording"` \| `"recovering"` \| `"processing"` | `commands/recording.rs` | Every dictation state transition. Suppressed when the recording has been superseded by a newer generation. | Main window (`useRecordingState`), overlay (visual state). |
| `dictation-generation-started` | `{recordingId}` | `commands/recording.rs` | When a live or legacy in-memory dictation generation claims the pipeline. Content-free and monotonic. | Overlay (`useOverlayRuntime`): advances its stale-event floor and clears older clipboard-only and microphone-failure cues. |
| `live-words-consent-persisted` | `boolean` | `commands/settings_store.rs` | Targeted to `dictation-preview` after the settings file commits. False clears immediately; true is only a notification and still requires a fresh durable consent read. | `DictationPreviewApp` |
| `main-thread-watch-status` | `{setting, runningThisLaunch, forcedByEnv, seq}` | `commands/main_thread_watch.rs` | After every saved change to the main-thread watch switch; targeted to `main` and `diagnostics`. | Diagnostics → Performance (`MainThreadWatchControl`) in both windows. A view subscribes first, then reads `get_main_thread_watch_status`, and keeps the higher `seq`. |
| `overlay-settings-persisted` | `null` | `commands/settings_store.rs` | Targeted to `overlay` after the settings file commits; no settings content is broadcast. | `useOverlaySettingsMirror` reads a guarded, read-only durable snapshot. |
| `dictation-partial` | `{recordingId, text, clipped}` | `commands/recording.rs` | A provisional snapshot of the trailing decode window (20s Core ML, 6s Whisper); `clipped` is true once the recording has outgrown it, so the text no longer starts at the beginning of the recording. Targeted to the `dictation-preview` window. Stale generations are rejected before and after decoding; the text never enters delivery, history, stats, files, or telemetry. | Live dictation preview popover (`useDictationPartial`) while the exact generation is recording. |
| `audio-initialization-stalled` | `{recordingId}` | `commands/recording.rs` | The current generation has spent 5 seconds in `Starting`; this is informational, not failure. | Overlay slow-connecting cue. |
| `audio-recovery-started` | `{recordingId, reason}` | `commands/recording.rs` | A starting/recording owner was cancelled, including when the 30-second hard deadline begins recovery. The app reports `recovering` and retains exclusive logical ownership until its worker exits, then returns to `idle`. A hard deadline also emits the failure event below. | Overlay recovering cue and diagnostics. |
| `dictation-model-unavailable` | `{reason, phase, model}` | `commands/recording.rs` | The selected speech model cannot serve a dictation. `reason` is `notInstalled`, `incomplete`, `downloading`, `unsupported` or `loadFailed`; `phase` is `start` (the start was refused before any capture) or `transcribe` (preparation failed while transcribing). `model` is the selected model's catalogue id (a setting), used to clear the cue once that model is repaired or another is selected. Content-free: no path or transcript. | Overlay: pill or notch shows the cue for up to 8 seconds (cleared early when the model is repaired or another is selected); clicking it opens Settings → AI & models → Speech-to-text. |
| `recording-initialization-failed` | `{recordingId, error, errorKind, statusCode, actionCode}` | `commands/recording.rs` | Initialization/runtime capture failed or crossed the 30-second hard deadline. A hard deadline emits this after `audio-recovery-started`. `error` is a fixed user-facing message; `errorKind` and the status/action pair are stable bounded enums validated together by consumers. Raw backend messages are never emitted. Emitted exactly once per generation. | Main error surface. A missing device renders the five-second mic-off/choose-microphone status; permission denial directs the user to microphone settings; other failures show bounded retry guidance. Neither path expands, focuses, nor resizes the overlay. |
| `recording-recovery-stalled` | `{recordingId, statusCode, actionCode}` | `commands/recording.rs` | A recording stop/teardown has exceeded the recovery grace period or its process exit is unconfirmed, including after sealed-sample delivery. The exact pair is `microphone_cleanup_stalled`/`restart_app`. | Main persistent, truthfully scoped restart guidance. |
| `recording-cleanup-finished` | `{recordingId}` | `commands/recording.rs` | A capture owner exits and joins after sealed-sample delivery, including normal exits without any stall warning. | Main clears only that owner's cleanup notice; Processing and delivered text remain intact. |
| `recording-interrupted` | `{recordingId, reason, deliveredSamples, durationMs, autoTranscribe, statusCode, actionCode}` | `commands/recording.rs` | The isolated capture worker ended unexpectedly after delivering zero or more samples. At least 8,000 delivered samples sets `autoTranscribe` and pairs the status with `wait_for_partial_transcription`; shorter captures pair it with `retry`. | Main window (`useRecordingState`) finalizes or discards the partial capture; overlay (`useOverlayRuntime`) shows the same validated action. |
| `transcription-complete` | `{recordingId, text, rawText, duration, interrupted, recording: {recordingId, modelId, profileId, stages: [{stage, outcome, changed}]}}` | `commands/recording.rs` | After a non-empty transcription is delivered. `rawText` is the backend recognition before transforms. `interrupted` is null or `{reason, deliveredSamples, durationMs}`. The profile ID in the immutable recording snapshot is nullable. Broadcast to all windows. | Main window (`useRecordingState` → history, stats, display). |
| `recording-cancelled` | `{recordingId}` | `commands/recording.rs` | A recording was discarded without transcription (speculative Both-mode hold, explicit cancel). | Main window, overlay (clears in-flight UI). |
| `auto-paste-failed` | `string` (hint) | `commands/recording.rs` via `injector.rs` | Clipboard or automatic-paste delivery failed, a focus safety check refused paste, or completion could not be confirmed. Messages claim clipboard readiness only after a confirmed write. Disabled auto-paste and missing Accessibility permission do not emit this error event. | Main window (`useRecordingState`, detailed hint with inline retry for 5s). |
| `dictation-delivery-outcome` | `{recordingId, outcome, retryable}` where `outcome` is `"clipboardOnly"` \| `"autoPastePosted"` \| `"clipboardWriteFailed"` \| `"unconfirmed"`, and `retryable` is true only when the delivery's target app identity was complete (an explicit retry pastes only into that app) | `commands/recording.rs` | Once after the current recording's text-delivery attempt. Content-free and generation-gated; stale/cancelled recordings do not emit. A recording that delivers nothing (no speech, too short, failed) emits none. | Overlay (`useOverlayRuntime`): shows the bounded manual-paste cue only for `clipboardOnly` (with a retry only when `retryable`), and newer outcomes clear older cues. The finish cue (`useOverlayFinish`) says Done only for `autoPastePosted`; no outcome is Nothing, `clipboardWriteFailed` is Not pasted, `unconfirmed` is Unconfirmed. |
| `file-output-failed` | `string` (hint) | `commands/recording.rs` | Saving the transcript/audio file failed; clipboard delivery still happened. | Main window. |
| `file-transcription-status-changed` | `boolean` | `commands/recording.rs` | `true` when an imported-file transcription starts, `false` when it finishes or aborts. Gates dictation and transform. | Main window (`useFileTranscription`). |
| `delivery-retry-feedback` | `{kind, message, retryable}`, where `kind` is `"auto_pasted"` \| `"clipboard_only"` \| `"empty"` \| `"busy"` \| `"failed"`, and `retryable` is false when another retry cannot paste either (the remembered target app was never identified) | `delivery_recovery.rs` | Each `retry_last_delivery` attempt publishes its bounded result, including no prior delivery and concurrent retry refusals. | Main banner (`useDeliveryRecoveryListeners`). The initiating overlay uses its command's returned result so unrelated or stale broadcasts cannot revive a cue. |
| `corpus-recording-status` | `{state, error}`, where `state` is `"starting"` \| `"recording"` \| `"saving"` \| `"recovering"` \| `"idle"` \| `"error"` | `commands/corpus.rs` | Each personal-corpus capture transition. `error` is null outside the error state. | Settings corpus recorder. |

## Meeting capture

Meeting transcript text is carried only by the targeted finalized-segment UI
event and local SQLite reads. Structured meeting logs are independently
sanitized, and the fleet log shipper drops the entire `meeting` stream.

| Event | Payload | Source | When it fires | Listeners |
|-------|---------|--------|---------------|-----------|
| `meeting-status-changed` | `MeetingRuntimeStatus {generation, sessionId, phase, elapsedMs, microphoneActive, systemAudioActive, echoCancellation, errorCode, discardedSessionId?}` | `meeting_capture.rs` | On start/setup/channel-ready/stop/processing/failure transitions. Successful idle may carry the ID of an empty short session just removed. Contains no transcript or path. | Main (`useMeetings`), overlay (distinct meeting state). |
| `meeting-segment-finalized` | `MeetingSegment` | `meeting_capture.rs` | After a pending chunk transcribes and its final segment transaction commits. | Main (`useMeetings` bounded live transcript). |
| `meeting-speakers-updated` | `{sessionId}` | `meeting_diarization.rs` | The current idle-only speaker pass commits conservative remote-speaker assignments for the exact meeting session. Contains no transcript, speaker name, or turn data. | Main (`useMeetings` refreshes meeting detail). |
| `meeting-segment-failed` | `{sessionId, segmentId, errorCode}` | `meeting_capture.rs` | A durable pending chunk could not be read or transcribed and transitioned to failed. Contains no text/path. | Main (`useMeetings` actionable warning). |
| `meeting-suggestion-changed` | `{token, title, startMs, endMs} \| null` | `meeting_suggestions.rs` | A consented Calendar suggestion appears, expires, is invalidated, or is dismissed. Sent only to main and overlay; contains a private event title and must never be logged. | Main and overlay suggestion hooks. |
| `accept-meeting-suggestion` | `{token}` | Overlay frontend, targeted to main | Explicit Accept click. Carries no title or attendee override and starts no capture itself. | Main routes the token through `useMeetings.start` to normal `start_meeting` admission. |
| `meeting-audio-invalidated` | `{sessionId: string \| null}` | `meeting_audio.rs`, called by meeting deletion and pruning | Before retained audio for the selected session may be removed. Pruning, including meeting-start retention, emits only for sessions selected for removal; no-op pruning emits nothing. A null session ID is reserved for Delete all. Pending byte reads are also revoked. Sent only to main. | Main playback hook stops sources and discards stale reads and decodes. |
| `system-audio-permission-changed` | `SystemAudioAccess {permission, captureReady, audioFlowing, needsRelaunch}` | `commands/meeting.rs` | After the user explicitly runs the short-lived permission probe. `permission` is `"unknown" \| "granted" \| "denied" \| "unsupported"`; the other fields are booleans. | Main permission banner (consumer contract alignment and `useMeetings` subscription tracked in #953). |

`system-audio-permission-changed` carries the full access object, not a bare
permission string. Consumers must read `payload.permission`; `captureReady`
describes tap readiness, `audioFlowing` may be false on a silent Mac even with
permission granted, and `needsRelaunch` indicates a grant has not reached the
current session. Issue #953 tracks aligning the permission banner and adding
the `useMeetings` subscription to this emitted contract.

## Models

| Event | Payload | Source | When it fires | Listeners |
|-------|---------|--------|---------------|-----------|
| `download-progress` | `{modelName, attemptId, requestId, received, total, phase, repeatedRepair}` | `commands/models.rs` | During the exact requested model attempt. Byte downloads use `downloading`; Core ML uses `preparing`, `repairing`, `initializing`, and `validating`; archive extraction uses `installing`. `total` may be 0. Consumers lock to the first positive attempt ID for their requested model and ignore unrelated/stale events. Owned callers additionally match their request ID. | Settings download UI, `ModelDownloader`, onboarding, Performance Lab. |
| `model-runtime-status-changed` | `ModelRuntimeSnapshot` | `model_runtime.rs` | On every lifecycle transition (selecting, loading, warming, ready, unloading, failed). Generation-ordered, so a stale load can't overwrite a newer status. | Settings, onboarding, Performance Lab. |

## Keyboard

| Event | Payload | Source | When it fires | Listeners |
|-------|---------|--------|---------------|-----------|
| `hold-down-start` | `()` | `keyboard.rs` | Hold key pressed (immediately in hold-down mode; after the 200ms promotion timer in Both mode). | `useHoldDownToggle`, `useCombinedToggle`. |
| `hold-down-stop` | `()` | `keyboard.rs` | Hold key released after a valid hold. Also emitted by `update_keyboard_key` when the key changes mid-hold, so no recording is stranded. | `useHoldDownToggle`, `useCombinedToggle`. |
| `double-tap-toggle` | `()` | `keyboard.rs` | A valid double-tap sequence completes. In Both mode, emitted on release when the hold was never promoted. | `useDoubleTapToggle`, `useCombinedToggle`. |
| `hotkey-tap-rejected` | `{reason: "second_tap_expired", mode: "double_tap" \| "both"}` | `keyboard.rs` | An idle first tap is not followed by a second within 400ms. Never for holds, combos, processing skips, or valid double-taps. | Overlay — amber timing-miss flash, only when `hotkeyMissFeedback` is on. |
| `keyboard-listener-error` | `string` | `keyboard.rs` | The rdev listener thread errors. | All three recording hooks; they wait 2s and restart the listener. |
| `app-disabled-changed` | `boolean` | `commands/keyboard.rs` | Global disable toggled from the tray or the overlay's power button. | Main window, overlay (`useOverlayRuntime`). |
| `key-capture` | `{token, outcome: "key", id}` \| `{token, outcome: "refused", reason}` \| `{token, outcome: "cancelled"}` | `keyboard.rs` | A press-to-set capture from `begin_key_capture` ends. `id` is a key id (trigger) or chord id (shortcut). `reason` is `types_text`, `combination`, `needs_modifier`, `reserved` or `unsupported`; refused keys are never named. Escape cancels. | Settings and onboarding key fields. |
| `key-capture-progress` | `{token, partial}` | `keyboard.rs` | While a capture runs: the held modifier id (trigger) or held-modifier chord prefix such as `shift+cmd+` (shortcut); empty when nothing is held. | Settings and onboarding key fields. |
| `lid-state-changed` | `"open"` \| `"closed"` \| `"unknown"` | `lid_watch.rs` | After a display configuration change (which closing or opening the lid causes), when a settle re-read at 0, 0.3, 1 or 3 s differs from the last value read. | Main window: picks the lid-open or lid-closed dictation key and Paste Last chord. |

**Dead listener:** `useCombinedToggle` registers `hold-down-cancel`, which nothing emits. In Both mode an unpromoted tap emits nothing at all, because no recording was ever started.

## Dictation owner

| Event | Payload | Source | When it fires | Listeners |
|-------|---------|--------|---------------|-----------|
| `dictation-owner-start` | `()` | `dictation_owner.rs` | Targeted to the overlay page once `main` has been closed, releasable and idle, and repeated while that holds. | `BackgroundDictation` host claims ownership. |
| `dictation-owner-yield` | `{page, handoff}` | `dictation_owner.rs` | Targeted to the current owner when another page claims dictation. | `onOwnerYield`: settles writes, then calls `dictation_owner_yielded`. |

## Overlay

| Event | Payload | Source | When it fires | Listeners |
|-------|---------|--------|---------------|-----------|
| `overlay-geometry-changed` | `OverlayGeometry` (never null) | `commands/overlay.rs` | A startup, display configuration (monitor plug/unplug, lid open/close), app activation, or Space change alters the measured placement (for example menu-bar visibility). An unchanged measurement emits nothing, and the centred x never depends on the frontmost app. Carries the recomputed contract. | Overlay: `useOverlayGeometry` re-renders from it; `useOverlayExpansion` treats it as an authoritative reset — cancels timers, forces collapsed, issues one corrective resize. |
| `overlay-surface-changed` | `OverlayGeometry` | `commands/overlay.rs` | A successful acknowledged activity/placement/expansion transaction publishes its target geometry after native setters. With deferred contraction, the applied native frame temporarily remains larger. | Overlay: `useOverlayGeometry` renders the new target without resetting the hover controller. |
| `overlay-position-applied` | `{requestedOffset, appliedOffset, minOffset, maxOffset}` | `commands/overlay.rs` | Native calibration or placement refresh applies the overlay frame. Carries only logical-point offsets/bounds. | Active Settings calibration keeps its draft and enabled controls aligned with the effective native position. |
| `overlay-visible-changed` | `boolean` | `commands/overlay.rs` | `show_overlay` emits `true` after showing the window; `hide_overlay` emits `false` after hiding it. | Overlay: gates the expansion controller's cursor poller. Defaults to visible on mount so first hover works before an event. |

## Diagnostics and benchmarking

| Event | Payload | Source | When it fires | Listeners |
|-------|---------|--------|---------------|-----------|
| `performance-run-completed` | `PerformanceRunV1` | `performance_metrics/mod.rs` | A dictation or imported-file run finishes and is persisted. Retired content-free run kinds remain readable. | Log viewer (`usePerformanceDiagnostics`). |
| `performance-resource-sample` | `ResourceSampleV1` | `performance_metrics/mod.rs` | Once per second from the resource heartbeat: host CPU, main-process CPU/RSS/Rust-heap/FFI-heap, and sidecar process figures. | Log viewer charts. |
| `performance-diagnostics-cleared` | `()` | `performance_metrics/mod.rs` | Local run history and samples were deleted. | Log viewer (resets views). |
| `diagnostics-tab-requested` | `{tab, seq}`: `tab` is one of `"events"`, `"runs"`, `"performance"`, `"latency"`, `"reports"`, or `"transforms"`; `seq` grows with every request | `commands/performance.rs` | `show_diagnostics_window` shows and focuses the Diagnostics window, then targets the requested validated tab to that window. A page that loads later reads the same request with `get_requested_diagnostics_tab`; it keeps the higher `seq`. | Diagnostics window (`DiagnosticsWindowApp`). |
| `benchmark-progress` | `BenchmarkProgress {completed, …}` | `benchmark.rs` | During a Performance Lab run, per completed model/fixture unit. | Performance Lab. |
| `microphone-startup-benchmark-progress` | `{schemaVersion, runId, benchmarkRunId, completedCycles, totalCycles, currentCycle, phase, backend, fallbackOccurred, lastSetupStep, lastSetupTransition}` | `commands/microphone_startup_benchmark.rs` | Main-window-targeted progress for the exact active startup diagnostic. Stable phases cover starting, capture, stopping, recovery, owner wait, and completion; backend/setup values are fixed enums with no device identity or raw native error. | Performance Lab (`MicrophoneStartupBenchmark`), after strict schema and run-ID validation. |
| `vocab-scan-progress` | `VocabScanProgress {scanId, files, skipped, terms, …}` | `commands/recording.rs` | Throttled during a code-vocabulary folder walk, plus once at completion. Correlated by `scanId` so a superseded scan can't overwrite a newer one. | Settings (`useVocabScan`, `VocabScanStrip`). |

## Structured logging

| Event | Payload | Source | When it fires | Listeners |
|-------|---------|--------|---------------|-----------|
| `app-event` | `AppEvent` | `telemetry.rs` (`TauriEmitterLayer`) | For **every** `tracing` event in the Rust backend. | Log viewer (`useEventStore`). Release `pipeline` strings are stripped; `transform`, `meeting`, and `keyboard` strings are restricted by key **and** value to explicit stable vocabularies in all builds. Keyboard events never carry the identity of a non-hotkey key, only a bounded `key_class`, and every stream redacts any other key name to `[key]`. |

Transcript stage telemetry uses the versioned stage vocabulary from
`PerformanceStageV1`, including `spokenStructure`. It carries only stage
identity, timing, outcome, and changed state; transcript and command content
remain excluded.

Live dictation lifecycle telemetry is separately correlated by a positive
`recording_id` and the stable codes `pipeline.dictation_requested`,
`audio.capture_started`, `audio.capture_ready`,
`pipeline.dictation_stop_handoff`, and `pipeline.dictation_terminal`. Audio
stages must also carry `owner_kind: "dictation"`. The terminal event contains
only an allowlisted `outcome`, an allowlisted `error_code`, numeric
`char_count`, and the correlation ID. Release stripping preserves those exact
vocabularies while dropping arbitrary string values.

`pipeline.dictation_completed` also carries the content-free press-to-paste
cohort facts, which survive release stripping because they are a number and
booleans, never strings:

- `release_to_paste_ms`: the native key release of the accepted *keyboard* stop
  to the instant Murmur posted the native paste key event. The release is the
  hold-to-talk key release (`hold_release`), or the double-tap's stop-key
  release; a main-window button (`other`), overlay click, or silence auto-stop
  that wins the stop gets none, even when a hold release was stamped first. The
  end is the post itself (the normal and Smart Destination routes alike), not
  the later settle, cleanup or idle emit. Omitted, never zero, when no keyboard
  release owns the stop or no paste was posted.
- `default_model`: `true` only when the run used the new-install default model
  (`parakeet-ultra-coreml`). The model name itself is still stripped.
- `auto_paste_posted`: `true` when Murmur posted the native paste event;
  `false` for clipboard-only, refused, failed or stopped delivery.

`pipeline.dictation_deferred_finish_panicked` (always on, `error`) reports that
a queued idle-guard finish panicked while the outermost core entry drained the
deferred finishes. It carries only the positive `recording_id` and an `origin`
from the fixed set `stop_capture`, `pipeline_exit`, `legacy_parse`, `dropped`;
the panic payload is never logged.

Fn / Globe key-down capture uses its own content-free codes on the `audio`
stream: `audio.speculative_capture_refused`, `audio.speculative_capture_flowing`,
`audio.speculative_capture_adopted`, `audio.speculative_capture_discarded`, and
`audio.speculative_capture_closed`. The keyboard stream adds
`keyboard.fn_capture_skipped`. They carry only a numeric `capture_id`, a bounded
`reason` label, `flowing`, and millisecond timings such as `open_ms` and
`teardown_ms`; adoption also carries the `recording_id`. A speculative capture
logs `owner_kind: "speculative"` until adoption, so dictation denominators
count only confirmed recordings.

`pipeline.dictation_preview_presentation` records the native live-preview
window lifecycle. It carries a positive `recording_id` and an `outcome` of
`shown`, `show_failed`, `hidden`, or `hide_failed`. The related
`pipeline.dictation_partial_tick` event uses `emit_failed` when Tauri rejects a
targeted partial event. The preview webview requests `shown` only after React
commits non-empty text for the current recording. Both schemas strip transcript
text, paths, and raw errors in debug and release builds.

`pipeline.vad_stream_outcome` (streaming or incremental speech detection, both
off by default) records how the Stop-time VAD was obtained for one recording: `recording_id`,
`outcome` (`used`, `no_speech_recheck`, or a fallback reason: `not_started`,
`model_load`, `inference`, `contended`, `buffer_reset`, `length_mismatch`,
`prefix_mismatch`, `backlog`),
and numeric `tail_windows`, `total_windows` and `finish_ms`. Exact-schema
sanitized in every build; no audio, text or paths.

`pipeline.stream_reuse_outcome` (decode while speaking, same setting) records,
once per dictation whose setting was on, whether Stop stitched pieces decoded
during recording: `recording_id`, `outcome` (`reused`, or the reason the whole
clip was decoded: `inactive`, `no_commit`, `decode_error`, `overlap_mismatch`,
`window_cap`, `buffer_reset`, `superseded`, `long_recording`,
`vad_not_incremental`, `bounds_mismatch`, `audio_mismatch`, `tail_too_long`,
`busy`, `stitch_mismatch`, `tail_decode_error`), and numeric `piece_count`,
`decoded_ms` (audio decoded at Stop; on a fallback the whole clip plus any discarded tail decode) and `overlap_words`. Exact-schema
sanitized in every build; no audio, text or paths. The preview tick outcome
`stop_pending` marks a tick skipped because the stop gesture had begun (for every dictation, whatever the setting).

`pipeline.window_decode_outcome` (`decodeDuringSpeechEnabled`, off by default)
records, once per dictation whose setting was on and that had no vocabulary, whether
Stop reused the Core ML windows decoded during recording: `recording_id`, `outcome` (`used`, or the
reason the whole clip was decoded: `inactive`, `no_windows` (under about 16 s of
speech), `decode_error`, `buffer_reset`, `audio_mismatch` (no window matched),
`final_decode_error`)
and numeric `window_count` (windows reused). Exact-schema sanitized in every
build; no audio, text or paths.

The weekly reliability contract is opt-in per request through numeric
`slo_contract: 1` on `pipeline.dictation_requested`; older requests never enter
an SLO denominator. Its supporting records are exact-schema sanitized in every
build:

- `audio.permission_prompt_changed` carries positive matching
  `recording_id`/`owner`, `owner_kind: "dictation"`, `state: "pending"` or
  `"resolved"`, and `prompt_pending_ms` only for `resolved`. A pending prompt
  excludes only startup latency; its attempt remains in every other reliability
  count. The evaluator separately excludes a non-prompt
  `user_cancelled_starting` terminal that arrives before the 400 ms target
  deadline. This records that the user ended the observation before the SLO
  could determine its outcome. Later cancellations and all other missing-ready
  attempts remain startup misses.
- `pipeline.dictation_state_changed` carries a positive `recording_id` plus
  unequal `from`/`to` values from `idle`, `starting`, `recording`,
  `recovering`, and `processing`. The accepted request record is emitted
  immediately before the `idle` to `starting` transition so telemetry work is
  included in request-to-first-PCM latency. Fleet correlation still uses the
  recording ID and app-session boundary rather than arrival order alone.
- `pipeline.dictation_presentation` carries a positive `recording_id` and one
  valid status/action pair: `microphone_cleanup_in_progress`/`wait`;
  `microphone_initialization_failed`/(`retry` or
  `open_microphone_settings` or `choose_microphone`);
  `microphone_cleanup_stalled`/`restart_app`; or
  `microphone_interrupted`/(`retry` or
  `wait_for_partial_transcription`). It is emitted only after the corresponding
  user-facing Tauri event succeeds.

Unknown extra fields are stripped while a valid required core survives.
Missing, invalid, or contradictory required/known fields collapse to the event
code alone. Device/app identity, presentation text, transcript/audio, paths,
and raw errors are never admitted.

Delivery-target verification uses the separate exact-schema code
`pipeline.delivery_target_verified`. It carries a positive `recording_id`;
`anchor_code` as `stop` or `start`, naming the frozen sample that was verified;
`stop_sample_code` as `complete`, `self`, `incomplete`, `mismatch`, or
`absent`, the shape of the accepted stop sample (`stop` requires `complete`,
and any other value requires `start`);
`outcome_code` from `verified`, `different_application`, `different_process`,
`process_relaunched`, `partial_identity_mismatch`, `lookup_unavailable`,
`start_identity_incomplete`, `start_target_is_self`, or `stale_owner`;
`source_code` as `native` or `none`;
`retry_count` from 0 through 2; `elapsed_ms` capped at 1,000;
`window_relation_code` as `unknown`, `same`, or `different`; and the booleans
`same_application`, `same_process`, `same_process_instance`,
`activation_changed`, `space_changed`, `current_is_self`, and
`ownership_current`. The window/activation/Space fields are diagnostics only:
same-process-instance window changes remain eligible, while any identity
mismatch or ambiguity fails closed. Verification prefers the sample frozen at
the accepted stop transition and falls back to the recording-start sample
whenever the stop sample is not a complete identity; `anchor_code` reports that
choice and never relaxes an outcome. A self-owned anchored target is
`start_target_is_self`; a later switch to Murmur remains
`different_application` with `current_is_self: true`. Equality booleans are
positive proof rather than invented negative evidence: contradictory native
PID or launch-instance evidence while bundle identity is unavailable is the
terminal `partial_identity_mismatch` outcome and is never retried into a later
target. The all-build sanitizer
strips unknown fields, collapses malformed required fields to the event code,
and always uses a constant summary. It never admits application or bundle
identity, PID/process-instance evidence, window titles, transcript or clipboard
content, paths, or raw errors.

Each delivery also emits the exact-schema code
`pipeline.smart_destination_delivery` with a positive `recording_id`;
`accepted_route` (the route frozen at acceptance) and `delivery_route` (after
smart preparation), each one of `disabled`, `clipboard_only`, `normal_paste`, or
`smart_target`; and `outcome_code`, one of `no_text`, `auto_pasted`,
`clipboard_only_auto_paste_disabled`, `clipboard_only_accessibility_denied`,
`clipboard_only_target_changed`, `clipboard_only_focus_not_editable`,
`clipboard_only_clipboard_changed`, `clipboard_only_paste_failed`,
`clipboard_only_smart_target_unavailable`, `clipboard_write_failed`, or
`unconfirmed`, `cancelled`, `expired`, `already_committed`, or
`operation_in_flight`. The stopped codes preserve their actual reason and use
the existing unconfirmed delivery presentation. The same all-build sanitizer
rules apply.

`pipeline.paste_safety` records fixed, content-free native delivery decisions. The routine `post`/`key_posted` success is logged at debug level; every refusal or stop stays at info.
Its exact all-build schema has `event_code`, `phase_code`, and `outcome_code`.
Preparation additionally requires `route_code` with the same four route values
as `pipeline.smart_destination_delivery`. Allowed phase/outcome pairs are:

- `preparation`: `ready`, `activation_requested`, `refused`, `refused_clipboard_only`, `timed_out`, `reply_lost`;
- `authority`: `cancelled`, `expired`, `already_committed`, `operation_in_flight`;
- `post`: `key_posted` (CoreGraphics dispatch, not insertion confirmation);
- `confirmation`: `structurally_confirmed`, `unconfirmed`, `not_observed`;
- `rollback`: `restored`, `refused`;
- `focus_proof`: `live_match`, `live_mismatch`, `identity_mismatch`, `frontmost_fallback_match`, `frontmost_fallback_mismatch`.

`focus_proof` is the final key-post focus decision. It additionally requires
`live_code` (`answered`, `not_attempted`, `setup_failed`, `ax_error`, `wrong_type`,
`pid_unavailable`, `slow`), the numeric `ax_status` (an `AXError` from -30000 to 0;
0 unless `live_code` is `ax_error`), and `live_elapsed_us` (at most 10,000,000).
A `frontmost_fallback_*` outcome means the systemwide AX query produced no PID.
`not_attempted` means the process-identity check refused before the query ran.
The record is emitted after the key post or refusal, never between the proof and
the post.

Unknown fields are removed; invalid codes collapse to the event code alone.
The summary is constant. No app/process identifiers, window titles, field
values, clipboard contents, transcript text, or raw native errors are admitted.
The existing `auto_pasted` result and delivery event code remain compatible and
mean a key was posted; only structural read-back produces insertion evidence.

A capture backend that exceeds its initialization budget emits the stable
structured code `audio.system_audio_graph_observed` from every install, armed
for hang diagnostics or not. It is a strictly content-free aggregate of the
Core Audio HAL at the hang instant — observed *before* the hung worker is
killed, because the blocker often clears when the killed client's transport
tears down — collected on a throwaway thread behind a two-second deadline so a
wedged `coreaudiod` cannot delay the kill/fallback sequence. Its all-build
allowlist admits only `event_code`, positive `capture_id`, the counts
`running_audio_process_count`, `tap_count`, `device_count`, and
`devices_running_count` (each at most 4,096), the booleans `query_timed_out`
and `probe_unavailable`, and `elapsed_ms` (at most 60,000). `elapsed_ms`
measures the HAL query alone; name resolution and rendering happen afterwards
and are excluded. `query_timed_out` means the query was started and did not
answer — direct evidence of a wedge — while `probe_unavailable` means the
probe thread could never be started, which is deliberately not reported as an
observed wedge. PIDs, process names, tap UIDs, device names and UIDs, and raw
errors are rejected at the telemetry layer, and the summary is the constant
`System audio graph observed`. Counts that contradict each other — more
running devices than devices, a timed-out or unstarted query that still
counted objects, or both failure flags at once — collapse to the event code
alone. At most one such event is emitted per capture attempt (keyed on the
monotonic `capture_id`). The identity-bearing rendering of the same
observation is retained only on armed installs, for the hang bundle; see
[Log Shipping](../features/log-shipping.md#server-armed-hang-diagnostics-hang_diagnosticsrs).

An exhausted dictation diagnostics-row start emits the stable structured code
`performance.store_operation_failed`. Its all-build allowlist admits only
`operation`, `error_class`, numeric `attempts`, and numeric `recording_id`.
SQL, SQLite messages, database paths, transcripts, and audio are rejected at
the telemetry layer. The Fleet watch groups this event by ingested app version
and safe error class.

## Updater

| Event | Payload | Source | When it fires | Listeners |
|-------|---------|--------|---------------|-----------|
| `check-for-updates-requested` | `()` | Native tray menu | The user selects `Check for Updates…` or the versioned update action. The main window is shown and focused first. | Main `App` → manual `checkForUpdate` or reopen the pending update dialog. |
| `updater-background-check-requested` | `()` | `commands/tray.rs` | `NSWorkspaceDidWakeNotification` fires after macOS wakes. | `useAutoUpdater`; a local six-hour gate decides whether any network request is due. |

## Frontend-emitted (window to window)

| Event | Payload | Source | When it fires | Listeners |
|-------|---------|--------|---------------|-----------|
| `appearance-changed` | `{revision, reason}` where `reason` is `"user"` \| `"repair"` \| `"reset"` \| `"import"` \| `"library"` | Main window appearance controller | After main commits a user edit, reset, import, library selection/update, derived-cache repair, or explicit high-water revision rollover to `1` in `murmur-appearance`. The event carries no colors, source metadata, queries, or file contents. System-mode OS changes do not emit. | Diagnostics appearance controller; it reloads storage with a bounded retry, ignores stale revisions, and accepts the single high-water-to-`1` repair rollover. |
| `settings-changed` | `()` | `useSettings`, `useOverlaySettingsMirror` | A window mutates persisted settings, so the other windows re-read localStorage. | Main window, overlay. |
| `overlay-owned-setting-committed` | `{ field: "autoPaste" or "disabled", value: boolean }` | Host `patch_overlay_setting` after persistence | Main applies only this field and updates its cache without rewriting disk. | Main window. |
| `overlay-calibration-changed` | `{active: boolean}` | Main Settings calibration control | Calibration starts or finishes. It carries no position; native preview movement remains command-owned. | Overlay switches its visual into or out of calibration mode and suppresses normal click/hover behavior. |
| `open-settings` | `()` | `useOverlaySettingsMirror` | The overlay's quick-settings card asks the main window to open Settings. | Main window (`useOpenSettingsListener`). |

**Dead listener:** `useShowAboutListener` listens for `show-about`, but the tray
menu has no About item (it is Show Murmur / Check for Updates / Disable Murmur /
Quit), so nothing emits it.

---

## Event payload types

### AppEvent

```typescript
interface AppEvent {
  timestamp: string;              // ISO timestamp
  stream: StreamName;             // tracing target
  level: LevelName;
  summary: string;                // the tracing message
  data: Record<string, unknown>;  // structured fields after privacy stripping;
                                  // high-value outcomes may include allowlisted event_code
}

type StreamName = 'pipeline' | 'audio' | 'keyboard' | 'transform' | 'meeting' | 'query' | 'system';
type LevelName  = 'trace' | 'debug' | 'info' | 'warn' | 'error';
```

Streams correspond to Rust tracing targets; levels to standard tracing severities. Color mappings for both live in `app/src/lib/events.ts`.

### AppearanceChangedEvent

```typescript
interface AppearanceChangedEvent {
  revision: number;
  reason: 'user' | 'repair' | 'reset' | 'import' | 'library';
}
```

Main is the only emitter and themed runtime. It handles
`matchMedia('(prefers-color-scheme: dark)')` locally while the saved mode is
System, so OS transitions do not emit appearance events.

The optional `production` field on `performance-run-completed` is a versioned,
content-free companion for native dictation version comparisons. It contains
only opaque local installation identity, bounded OS/configuration/device
classes and capture measurements. It never contains raw device IDs, paths,
transcripts, prompts, or vocabulary. Older records omit the field.
