# Murmur — Feature Map

Production audio capture is isolated in a signed, killable helper. Strict
capture-scoped framing, bounded callback rings, and interrupted-prefix
transcription keep the app responsive without discarding already-delivered
speech. See [Transcription](features/transcription.md) and
[Meeting Capture](features/meeting-capture.md) and its
[Meeting Review Workspace](features/meeting-review-workspace.md). Optional
[remote-speaker labels](features/meeting-diarization.md) refine clear system-audio
passages locally after the meeting.

This inventory tracks the current main branch; each area links to its detailed
feature doc. For system structure see [ARCHITECTURE.md](ARCHITECTURE.md).

---

## 1. Core dictation

**[docs/features/transcription.md](features/transcription.md)**

- Hold a key, speak, release — text lands on the clipboard and (optionally) pastes into the focused app.
- Murmur's dictation pipeline is fully offline: no cloud calls or API keys. Release builds send only privacy-stripped diagnostic metadata—never audio or text.
- Seven models across three local engines, all from one catalog (see [Models](#3-models-and-runtime)).
- One final-after-stop transcription path for every backend. Delivery happens exactly once.
- Recordings under 0.3s are discarded as phantom triggers.
- Imported-file transcription (`transcribe_file`) runs the same pipeline with live-only stages skipped.
- Import WAV, MP3, M4A, MP4, or MOV files through the picker or drag and drop.
  Video containers use the first audio track supported by the bundled decoder;
  video-only files and unsupported audio codecs receive explicit errors.

### Voice activity detection — [features/vad.md](features/vad.md)

- Silero VAD v5.1.2 trims silence before inference, preventing whisper hallucination loops.
- Sensitivity 0–100 (default 50) → threshold `1.0 - sensitivity/100`.
- No speech detected → transcription is skipped entirely.
- Context is cached per blocking worker rather than rebuilt per utterance.

### Recording modes — [features/recording-modes.md](features/recording-modes.md)

| Mode | Behavior |
|------|----------|
| Hold Down | Hold the trigger key to record; release to stop and transcribe |
| Double-Tap | Two taps (each <200ms, gap <400ms) start; single tap stops |
| Both | Both at once, via 200ms deferred hold promotion |

- Trigger keys: Left Shift, Left Option, Right Control, Fn / Globe, or F1–F20.
- Fn / Globe opens the microphone at key-down so the first word is kept. Presses that never become a confirmed dictation are discarded, with no transcription, file, or log content, within a 1.5 s backstop. Other keys never capture before a confirmed start. Murmur does not suppress the system Globe action ([details](features/recording-modes.md#fn-and-globe-key-down-capture)).
- Modifier+letter combos are rejected so normal typing never triggers recording.
- Optional amber overlay flash when a double-tap's second-tap window expires (`hotkeyMissFeedback`, off by default).
- Global disable from the tray ("Disable Murmur") or the overlay's power button.

### Mute speakers while dictating — [features/mute-speakers-while-dictating.md](features/mute-speakers-while-dictating.md)

- Opt-in (`muteSpeakersWhileDictating`, off by default): mutes the default output while a live dictation records so playback stays out of the transcript, then unmutes it. Calls on that output go quiet too.
- Changes only the output's mute, never the volume level or media playback, and opens no audio unit.
- Skips headphones (built-in jack) and Bluetooth outputs, outputs with no software mute, and outputs that are already muted. Never applies to meetings, the microphone test, or discarded Fn key-down capture.
- Mutes once the start cue has played out (500 ms cap) and unmutes when the stop is accepted.
- Restores only the device it muted and leaves it alone if the user unmuted it. A local record (device UID, elements, mute time) restores the speakers at the next launch after a crash, only within 10 minutes; an older record is dropped and the Mac stays muted. Unfinished restores retry on a short backoff until then.

### Stop on silence — [features/silence-auto-stop.md](features/silence-auto-stop.md)

- Opt-in hands-free finish for toggle-started recordings: 1.5s / 2.5s / 4s of trailing quiet ends the recording.
- Applies to any recording **not started by holding the trigger key** — double-tap, the main-window button, the overlay click, and locked mode, in every recording mode. While the key is physically held, the release owns the stop.
- Arms only after it has heard speech, and its threshold only ever rises above an absolute floor — on a quiet mic it does nothing rather than cutting you off. Stopping manually always still works.
- Optional, experimental **Smart Auto-Stop**: at each pause a local Smart Turn v3.2 model (~8.7 MB, user-initiated download) judges whether you sounded finished and stops early; the silence duration stays the ceiling and every failure falls back to it. Off by default.

### Meeting Capture — [features/meeting-capture.md](features/meeting-capture.md)

- Explicit long-form sessions capture microphone as **Me** and Mac playback as
  **Them** on separate native channels; no diarization or cloud processing.
- VAD-sized chunks transcribe incrementally through the selected shared model,
  with a distinct meeting overlay and mutual exclusion from dictation,
  imported files, corpus capture, and benchmarks.
- Searchable sessions and segments are durable in SQLite. Chunk WAVs are
  fsynced before pending rows and deleted only after transcript commit unless
  audio retention is enabled.
- Requires macOS 14.2+ and optional System Audio permission. The tap exists only
  during an explicit permission check or active meeting.
- [Name from calendar](features/meeting-calendar.md) finds events overlapping a
  finished meeting after an explicit click. The user selects and confirms the
  title and attendees. Calendar access is optional; manual naming remains available.
- Optional [meeting suggestions](features/meeting-suggestions.md) offer Start
  Notetaker when a video-call event is in progress and a supported meeting app
  or browser is frontmost. The setting defaults off and recording requires Accept.
- [Retained audio playback](features/meeting-audio-playback.md) plays the full
  Me/Them timeline or seeks from a selected segment on its canonical channel.
  Playback pauses for recording and voice work; unretained sessions explain
  why audio is unavailable.
- Copy or save speaker-labeled SRT/WebVTT captions using recorded segment times.
  Overlapping speech keeps its original timing and untranscribed sections are
  marked. Review summaries and audio are excluded from captions.

---

## 2. Text delivery

**[docs/features/text-injection.md](features/text-injection.md)**

- **Clipboard-first, always.** Auto-paste is layered on top and never the only path.
- Native `CGEvent` Cmd+V with a configurable 0–500ms delay and bounded target checks.
- **Smart destination** — opt-in on macOS: retain a recent verified text field across supported media controls, show the destination app, and keep uncertain deliveries on the clipboard. Delivery may briefly activate the destination; it never submits text.
- Auto-paste failure emits a hint with an inline **Try again** action in the
  non-activating overlay and main window. Every retry reports whether text was
  pasted, copied only, unavailable, busy, or failed without exposing content.
- **File output** — numbered `.txt` transcripts and/or 16kHz mono `.wav` audio to a chosen folder (default `Documents/Murmur`). While file output is on, auto-paste is suppressed without overwriting the user's stored preference.
- **Mirror captions to NotchPill** — opt-in, off by default, and shown in Settings only when macOS reports NotchPill installed. Mirrors the final transcript to `~/Library/Application Support/local-dictation/latest-caption.json` (`{text, timestamp}`) so the notch overlay can show what was just said. Owner-only (`0600`), most-recent-caption-only, written after the clipboard on a blocking task so it can never delay delivery, and deleted when the setting is switched off or NotchPill is removed. On-device; nothing is sent anywhere.

---

## 3. Models and runtime

**[docs/features/models.md](features/models.md)**

| Model | Engine | Accelerator | Size |
|-------|--------|-------------|------|
| Parakeet v3 | FluidAudio / Core ML | Apple Neural Engine | ~470 MB |
| Parakeet v2 | sherpa-onnx | CPU | ~1.2 GB |
| Whisper Tiny / Base / Small / Medium (`.en`) | whisper.cpp | Metal GPU | 75 MB – 1.5 GB |
| Whisper Large v3 Turbo | whisper.cpp | Metal GPU | ~3 GB |

- One catalog declares backend, accelerator, capabilities, install kind, and platform requirement per model. Unknown identifiers fail closed — no silent cross-model fallback.
- Serialized load / warm / readiness / unload lifecycle with generation-ordered status events.
- **Warm-on-record**: the model begins loading the moment recording starts, overlapping load with speech.
- Configurable idle release (5 min / 15 min / never).
- Streaming downloads with progress, atomic temp-then-rename publication, resumable Core ML extraction, and automatic Silero VAD co-download.

---

## 4. Text intelligence

All stages are deterministic and local. They run in one ordered pipeline: **cleanup → smart correction → smart formatting → spoken structure → spoken numbers → IDE context → CLI formatting**.

### Cleanup
Filler removal ("um", "uh") and sentence capitalization, each independently toggleable.

### Smart formatting — [features/smart-formatting.md](features/smart-formatting.md)
Turns clear spoken enumerations into lists; applies explicitly cued email/URL grammar; handles bounded same-utterance restatements ("no wait, make that…"). Bypassed in CLI/code/verbatim contexts and for imported files.

### Spoken structure — [features/spoken-structure.md](features/spoken-structure.md)
Single owner for spoken punctuation, lines, paragraphs, quotes, parentheses, slashes, symbols, ASR-punctuation arbitration, and sentence-boundary-aware `scratch that`. Basic/Extended/Union policy preserves the Spoken formatting and Smart Formatting switches without double-processing.

### Spoken numbers — [features/spoken-number-formatting.md](features/spoken-number-formatting.md)
Renders English cardinals as digits under a register-aware policy. Prose registers keep small counts such as "two of them" as words. Technical and Terminal convert eagerly and join digit runs (`8080`) and dotted versions. Every policy renders times (`4:30 PM`), dates and years (`September 17, 2026`), labels (`step 3`), and versions (`2.17.2`), and leaves hyphenated compounds (`two-factor`) alone. Invalid scale order fails closed at the last unambiguous group. Verbatim and imported audio remain literal.

### CLI command formatting — [features/cli-command-formatting.md](features/cli-command-formatting.md)
Deterministic formatting for spoken npm/npx, Git, Cargo, Docker, kubectl and similar commands — versions, flags, paths, operators, quotes, canonical aliases. Detection is prefix/trigger/profile bounded; project `package.json` names extend the local lexicon; ordinary prose is untouched.

### Vocabulary and correction
- **Code-vocabulary scan** — breadth-first walk of a chosen project folder (caps: 1000 files / 32 MB / 512 KB per file), extracting identifiers with live progress, a searchable view-all pop-out, and a cap warning. Top 96 terms feed Whisper's token-bound prompt; top 500 feed Smart Correction.
- **Smart Correction** — post-model correction applied to *every* backend's output. Tier 1 exact map, Tier 2 phonetic "sounds-like" restricted to structured identifiers (camelCase / snake_case / digit) so ordinary English isn't rewritten.
- **Explicit spoken aliases** — [features/vocabulary-aliases.md](features/vocabulary-aliases.md). Map exact recognized variants ("Tori", "Tory") to a canonical written term ("Tauri"). Ambiguity, cycles, and conflicts with built-in spoken phrases are rejected atomically.
- **Suggestions from history** — opt-in (`vocabularySuggestions`, off by default). Lists recurring names and identifiers from saved transcripts that are not yet saved spellings, for an explicit Add or Dismiss. Computed in memory on this Mac; delivered text is unchanged unless the user adds a term.
- **Context-cued variants** — built-in fixes such as `Tori` → `Tauri`, `Postgres SQL` → `PostgreSQL`, and `Maine` → `main` apply only in a Technical/Terminal register, with project context, or near a cue word. Counter-cues fail closed, so a person named Tori is untouched.

### Per-app dictation context — [features/per-app-profiles.md](features/per-app-profiles.md)
Per-bundle-ID profiles override auto-paste, cleanup, smart formatting, and CLI formatting, and select an explicit **Writing Style** (Inherit / Conversational / Polished prose / Code-technical / Verbatim / Notes). Resolved once into an immutable recording-start snapshot; app type is never inferred and app content is never captured. A bounded memory-only running-app picker with manual bundle-ID fallback fills the profile list.

### IDE context — [features/ide-context.md](features/ide-context.md)
Opt-in, per-profile, memory-only index of user-selected local roots. Corrects unique project symbols and canonicalizes explicitly triggered `@file` mentions to root-relative text. Never reads screen, selection, or clipboard. Ambiguous or stale references stay unchanged. Index contents are never persisted — only the chosen root strings are.

---

## 7. Interface

### Main window
The native title row keeps app status, updates, and Settings aligned with the
macOS traffic lights. Below it, a compact sidebar routes Home, Notetaker, and
Insights. A single gear/keyboard entry opens General and
the complete Settings workspace; customization no longer competes with the three
primary destinations in the Home sidebar. Home uses
a talk card labelled “Click to start dictating”, with the configured shortcut
and a passive month-summary strip. Recording feedback stays in the talk row.
Empty history omits the summary and disables Search, Filter and More; file
import remains available through drag-and-drop and the command palette.
Denied microphone access replaces the talk action with a System Settings
recovery action; returning from Settings refreshes live authorization.
The 208–384px resizable sidebar also supports a 48px icon rail.
History day groups use 28px above and 8px below their labels, with hairlines
only between rows in the same day. Time uses right-aligned tabular sans;
Copy and More occupy a reserved column and appear on hover or keyboard focus.
The Home month summary and full Insights destination use only
durable local statistics. [Insights](features/insights.md) shows four summary
figures, an opt-in daily word goal, opt-in personal bests, an opt-in
"When you dictate" hour-of-day card and an opt-in 12-week pace trend (all off
by default), a Words/Speed daily chart
and an eight-week activity calendar. Nonzero
dictation time, corrections taught and this month's completed meetings live
under More statistics. Estimated typing time saved compares typing at 40 words
per minute with dictation time.

Local counters retain corrections proposed and taught, scope choices, and successful Paste Last uses. Meeting minutes use native capture elapsed time
before processing, excluding the UI timer and transcript processing time.

Main owns stats writes. Other webviews send completion receipts containing
only counter metadata. Preset names stay in local statistics;
text, instructions, preset bodies, app identifiers, and project paths never
enter stats. Reset clears the new counters along with the existing totals.
Older stats load with zeroed new counters.

Home keeps inspectable vocabulary, app-style, and
regular-use milestones—not a tuning percentage, acoustic-training claim, or
fabricated unlock. Insights aligns its daily chart and calendar at regular
widths and stacks them in its scrolling content column at compact widths. File
drag-and-drop, the command palette, history actions, and cancelable
file-transcription toasts remain available.

### History workspace — [features/history-workspace.md](features/history-workspace.md)
The Transcripts tab provides match highlighting and Mic/File filters over a
rolling 200-entry history. The Meetings tab lists and searches durable Me/Them
sessions, supports copy/text export, and deletes one or all sessions locally.
Opt-in **Delete transcripts automatically** (Never by default; 1/7/30/90 days)
removes unpinned transcripts past that age, after confirming any immediate deletion.
Opt-in **Show what Murmur changed** (off by default) adds a per-transcript
comparison of the raw recognition with the delivered text: a word diff, the
stages that changed it, and Copy what was heard. Display-only.
Opt-in **Show app profile in History** (off by default) tags live dictations
with the app profile they resolved at recording start and adds an App section
to the Filter menu. Display-only.
Select transcripts to combine (overflow menu) copies several takes as one
plain-text block, oldest first, without changing stored history.
### Command palette — [features/command-palette.md](features/command-palette.md)
`⌘K` opens a keyboard-first launcher for every settings page and the common main-window actions, with deterministic tiered ranking. `⌘F` focuses transcript search, `⌘,` opens Settings → General, and `⌘L` opens Settings → Performance.
Opt-in **Find transcripts in the command palette** (off by default) also lists
up to five matching saved transcripts under the commands; Enter copies one.
Display-only.

### Overlay — [features/overlay.md](features/overlay.md)
Notch-anchored Dynamic Island. Idle sits flush with the notch showing a small mic tab; recording expands with a red dot and a 7-bar waveform driven by real audio levels at 60fps via direct DOM writes; processing shows a spinner. Hover for 150ms opens a compact quick-settings card (intent-gated, so a graze doesn't pop it). Single click stops; double-click toggles locked mode. Non-activating — clicks never steal focus. Geometry comes entirely from Rust and re-derives on display changes. Settings provides a native live calibration preview with one-point controls, explicit Save/Cancel, Reset, and a bounded ±12pt durable offset.

### Settings — [reference/settings.md](reference/settings.md)
Settings opens on **General**. The **Customize** page is a compact hub of
independent destinations: **Text & vocabulary** and **App overrides**. Every hub destination has
a visible route back. Returning restores keyboard focus to the destination that
opened it. The persistent Settings navigation also exposes
General, Recording, Delivery, Meetings, Text & Vocabulary, AI & Models,
Appearance, Performance Lab, and Diagnostics directly. Search spans those
pages. Power-user controls live in Advanced disclosures.

Dictation Settings also includes a local-only
[live microphone input test](features/microphone-input-test.md) with RMS/peak
metering, quiet/clipping guidance, automatic pause/resume around dictation,
exact device switching, and no retained PCM.
Opt-in [Smart Auto routing](features/transcription.md#smart-auto-microphone-selection)
uses recent verified signal from approved inputs. Separate background-check
consent enables bounded idle-only candidate checks with confirmed teardown,
cooldown, and finite retries. The Settings row and overlay distinguish a check
in progress from an available input and a verified next-capture choice.

### Appearance — [features/appearance.md](features/appearance.md)
System/Light/Dark appearance with accessible custom controls, a durable local
theme library, independent light/dark selection, VS Code JSON/JSONC import, and
an explicit Open VSX community browser. Community search/download is
user-initiated, license- and integrity-checked, and never executes extension
code. The main window owns the active cache and native title-bar appearance;
transparent utility windows remain unsynchronized always-dark glass.

### UI design system — [features/ui-design-system.md](features/ui-design-system.md)
Shared native chrome, semantic appearance colors, constrained geometry/type
tokens, dashboard/sidebar primitives, and transcript-card invariants keep the
redesigned surfaces visually consistent as features evolve.

### Onboarding — [features/onboarding-flow.md](features/onboarding-flow.md)

The eight-step first-launch assistant leads directly to Home. One content-free,
once-only hint reacts to an expired double-tap window.
Either setup-assistant entry point resets hint state; upgrades preserve hint
dismissals while removing retired local progress data.
First-launch wizard: Welcome → Microphone → Accessibility → optional System
Audio → optional Calendar → Model download → Hotkey → Done. The mic step fires
the native macOS prompt in-app; permission steps update when the user returns
from System Settings; denied/stale-TCC states get inline reset-and-retry.
Already-downloaded models are detected and badged. The chosen recording mode and trigger key are saved at
completion. Existing installs with permissions and a model are grandfathered.
Re-runnable from Settings → App.

### System tray
Static white waveform icon. Menu: Show Murmur, Disable Murmur (check item), Quit. Left-click shows the main window.

---

## 8. Diagnostics and evaluation

### Performance workspace — [features/log-viewer.md](features/log-viewer.md)
Embedded under Settings → Model → Advanced with **Events**, **Runs**,
**Performance**, **Compare** tabs. Stream chips (`pipeline`,
`audio`, `keyboard`, `transform`, `system`) and level filters, expandable JSON
rows, auto-scroll that disengages on manual scroll, copy-all and clear.

### Performance diagnostics — [features/performance-diagnostics.md](features/performance-diagnostics.md)
Bounded local run history (200 runs, 600 resource samples) in SQLite: per-stage timings, CPU/memory timelines, transform-stage correlation, warm-vs-cold state, and RSS deltas. Incomplete runs claiming success are rejected. No dictated text is ever recorded.

### Main-thread diagnostics — [features/main-thread-diagnostics.md](features/main-thread-diagnostics.md)
Content-free spans for every queued main-thread job, main-thread command, and run-loop busy span, joined to each paste's main-thread wait by recording id. Off by default; armed at launch by the Diagnostics → Performance setting (takes effect after a restart) or by `MURMUR_MAIN_THREAD_WATCH=1`.

### Report comparison — [features/diagnostic-report-comparison.md](features/diagnostic-report-comparison.md)
Portable reports import into a session-only Reports workspace for schema-validated side-by-side comparison. Imported data is never silently adopted into local run history; invalid or oversized reports fail closed.

### Performance Lab — [features/performance-lab.md](features/performance-lab.md)
Benchmark installed models against bundled fixtures on your own machine. Three accuracy tiers per model/fixture — raw decoder WER, normalized WER (formatting differences don't count as errors), and delivered WER after the production transform pipeline. Stress fixtures (jargon, numbers, disfluent, 64s extra-long, fast speech) desaturate ranking. Shared Metal/ANE init is measured separately rather than charged to the first model loaded. A separate five-cycle microphone startup diagnostic exercises the signed production capture path, reports whole-cycle and per-backend first-PCM distributions, fallback and exact failed setup steps, and preserves single-owner teardown and the existing backend memo. Reports export as privacy-safe JSON with optional auto-save for complete runs.

### Evaluation harness — [features/evaluation-harness.md](features/evaluation-harness.md)
Strict versioned fixtures, a deterministic no-hardware CI tier, an opt-in installed-model/audio tier, and machine-readable recognition/transformation/delivery reports via `murmur-eval`.

### Internal performance harness — [features/internal-performance-harness.md](features/internal-performance-harness.md)
Developer-only `Murmur Bench` build and Fleet Mac runner for replaying a private,
SHA-256-verified 20-clip voice corpus against baseline and candidate commits.
The compile-time feature, recorder IPC, separate bundle/data/log namespace,
headless runner, and regression gate are excluded from normal distribution.

## 9. Platform, privacy, distribution

- macOS 14+ on Apple Silicon. App builds fail explicitly for non-macOS targets.
- Developer ID signed and notarized; hardened runtime; capture helpers ship with dedicated entitlements; release finalization fails closed on any unexpected bundle executable.
- Release builds use `opt-level = "s"`, LTO off, 16 parallel codegen units, and panic abort; stripping remains disabled so Tauri can patch the updater bundle-type marker.
- **Auto-updater** — [features/auto-updater.md](features/auto-updater.md). Due-gated checks on launch, every six hours, foreground activation, and macOS wake against `latest-v2.json`; passive homepage/menu-bar availability indicators; ed25519 signatures; required-version enforcement; progress and auto-relaunch.
- **Privacy boundaries**: release `pipeline` events drop all strings; `transform` and `meeting` events are restricted to explicit stable vocabularies in *all* builds; the remote log shipper excludes the entire meeting stream; selected paths are excluded from logs; instructions never enter history or stats. Meeting transcripts always persist locally in SQLite; meeting audio persists only when explicitly retained, apart from disclosed bounded temporary system audio for opted-in speaker refinement.
- All local data is inspectable and deletable from within the app.

---

## 10. Development surface

| Area | Location |
|------|----------|
| Rust backend | `app/src-tauri/src/` — 161 registered commands |
| Frontend | `app/src/` — React 18 + TypeScript + Tailwind 4 |
| Capture worker | `app/src-tauri/sidecars/capture/`, protocol in `crates/capture-helper-protocol` |
| Diagnostics MCP tool | `tools/murmur-diag/` |
| Benchmark fixtures | `bench/` |
| Release/packaging scripts | `scripts/` |
| Workflow/artifact policy tests | `tests/` |

Tests: Rust unit and integration (`cargo test -- --test-threads=1`), frontend vitest (`npm test`), TypeScript (`npx tsc --noEmit`). CI runs all of these plus Omen code-quality analysis and automated PR review.
