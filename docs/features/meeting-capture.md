# Meeting Capture

Meeting Capture is an explicit, local-only long-form recording mode for macOS
14.2 and newer. It records the selected microphone and Mac playback as separate
streams, transcribes both incrementally with the selected local model, and
stores an ordered transcript in SQLite. After capture, users can
review the durable transcript and speaker labels.

## Review workspace

The Meetings tab opens a weekly calendar. Dots mark dates with meetings. Select a
date, then a row to read its transcript. The row’s More menu can copy the
transcript without opening it. Find meeting searches across dates. The
recording dock remains available while browsing.
Users can rename a meeting, name it from Calendar, change per-session speaker
display labels, copy or export the transcript, and play retained audio.
After export, select the filename or Open to open the file, or Show in Finder
to locate it. Recent exports remembers up to eight destinations until quit.

## User contract

- Start or stop from **Meetings**, or with the command palette.
- **Me** is microphone audio. **Them** is system playback. Optional
  local remote-speaker labels can refine unambiguous
  Them passages after transcription. Experimental speaker-echo reduction is off by
  default. When enabled, it uses system playback as a reference to reduce
  speaker bleed in Me. It passes through the original microphone stream if
  processing fails and leaves Them unchanged. This opt-in
  AEC3 path has no recorded acceptance gate for enabling it by default. The
  offline evaluation found that it ducks the user
  during double-talk, so the shipped configuration should not be enabled by default.
- On the Mac's speakers, the microphone can also hear remote speech.
  Independently of the experimental setting, review hides a **speaker echo**: a finished
  Me segment whose text and timing match finished Them speech. One- or two-word
  segments must match exactly after normalization, with strong overlap and
  at least one tightly aligned boundary. Longer segments must match at least 80%
  of their words in order and line up in time with a matching Them passage,
  even across nearby chunks. The mark is computed when the transcript is read, so stored
  segments, audio, and search stay unchanged. A
  **Show N speaker echoes** toggle reveals them dimmed. Text, Markdown, SRT,
  and VTT exports and the copied transcript leave them out; JSON keeps every
  segment with `echoOfSegmentId`. Different words and clearly delayed
  read-backs stay visible. Identical replies spoken at nearly the same time
  can still be marked as echoes; the toggle reveals them.
- The overlay shows a persistent two-dot meeting state from accepted start
  through capture stop. A spinner remains while final durable chunks transcribe.
- Dictation, file transcription, benchmarks, corpus capture, selected-text
  meeting capture, and interrupted-meeting recovery refuse to start
  over one another instead of contending for Core Audio or the model.
- Audio retention is off by default. A chunk WAV is deleted only after its
  transcript commits. Users may retain audio and set age/session-count caps.
- Deleted meetings, including meetings removed by the age or session-count
  cap, move to Trash for 30 days with any retained audio. They can be restored
  or permanently deleted from Trash.

## Capture boundary

`murmur-capture-worker --production-v11` owns both native streams:

1. A private, unmuted stereo `CATap` captures global system output and the
   realtime callback downmixes it to mono without allocation.
2. A private aggregate device binds the tap to an IOProc callback. A tap-only
   aggregate receives no callbacks until some process output stream runs, so on
   a silent Mac the worker runs a silent IO proc on the default output device
   once the tap has stayed quiet for 150 ms, until the first system buffer or
   3 s. After that first buffer the tap keeps delivering silent buffers on its
   own.
3. The existing AUHAL microphone path captures the selected input.
4. Each callback writes only to its own preallocated eight-second SPSC ring.
5. The worker drains those rings into channel-tagged, capture-scoped PCM frames.
6. When the user opts in, WebRTC AEC3 consumes 10 ms System reference frames
   and emits processed Microphone frames. System PCM remains unchanged.

The protocol carries `channel`, per-channel `sequence` and `sample_offset`, and
a best-effort worker monotonic timestamp. The host rejects gaps, duplicates,
rate changes, wrong capture identity, wrong nonce, unknown channels, and non-v11
frames. It never mixes the streams.

The production protocol freezes echo cancellation at meeting start. The worker reports
`disabled`, `active`, or a typed `bypassed` reason before microphone PCM. A
callback-clock discontinuity or processing backlog moves AEC into a bounded
`recovering` state. Murmur passes through raw microphone audio while three
fresh callback pairs establish a new timeline, then creates a new AEC3
processor. Each attempt waits 250 ms before checking the clocks and has a
three-second deadline. Three unsuccessful attempts in one recovery episode end
in `bypassed` for the rest of the meeting. Thirty seconds of uninterrupted
active processing resets that budget, so later route changes start a new
episode. Initialization and processor failures bypass immediately. The worker
retains each raw 10 ms microphone frame until processing succeeds, so every
transition to raw PCM preserves the near-end samples without duplication.

Protocol v11 also carries bounded `InputResolution` evidence before the live
microphone backend opens: backend, enumeration outcome, knowable pinned-input
presence, a count capped at 256, and default-input availability. It contains no
device ID, display name, raw error, path, or audio content.

The tap exists only inside an explicit permission probe or meeting session.
Status reads return a cached `unknown`/`granted`/`denied`/`unsupported` value and
never create a tap. Stop waits two seconds for the worker teardown receipt,
then uses the exact managed process group and confirms termination. Closing the
parent pipe also makes an orphaned worker leave its loop and drop the IOProc,
aggregate device, and tap in reverse creation order.

## Incremental pipeline

The host has three bounded stages:

```text
two 8-second callback rings
  → protocol reader / 128-frame PCM queue
  → per-channel streaming resampler + VAD chunker
  → fsynced 16 kHz mono spool WAV + pending SQLite row
  → serialized model-runtime worker
  → final segment transaction + optional WAV deletion
```

Silero VAD examines 500 ms windows independently per channel, retains 250 ms
of pre-roll and 500 ms of trailing silence, and forces a boundary at roughly 15
seconds (at most one analysis window later). The segmenter warms VAD and signals
readiness before the host tells the worker to begin capture; a short bounded
queue retry absorbs scheduler jitter without hiding sustained backpressure.
VAD Off produces fixed-size chunks. Only one chunk's samples enter inference at
a time; the wake queue has one token and pending work is fetched one SQLite row
at a time. The one-hour accelerated test asserts buffers remain bounded.

The persisted session freezes model, language, punctuation, and audio-retention
policy at start. `PreparationReason::Meeting` uses the same serialized
`ModelRuntimeManager` as dictation, and the idle monitor cannot unload it while
live or recovery inference owns the meeting flag.

## Durability

The store lives under the app data directory in `meetings/`:

- `meetings.sqlite3` uses WAL, `synchronous=FULL`, foreign keys, and schema v7.
- `meeting_sessions` stores start/end, status, selected model/language, frozen
  punctuation/audio policy, optional title and title source, the ordered attendee
  list, a stable content-free failure code, and optional Trash and restore
  timestamps. Sessions from before the metadata migration have no title or title
  source and an empty attendee list.
- `meeting_segments` stores speaker, per-channel sequence, relative timing,
  pending/final/failed status, text, and an optional relative spool path.
- `meeting_artifacts` stores one validated schema-v1 derived result plus its
  content-free runtime, peak helper RSS, and monotonic revision; deleting the
  session cascades it.
- `meeting_remote_speakers` stores session-local display labels. Remote segments
  may reference a speaker in that same session; Me segments cannot.
- `meeting_reviews` stores one revisioned reviewed snapshot and its bounded
  channel display labels. It never stores or mutates raw transcript evidence.
- Separate FTS5 tables index finalized segment text and the current meeting title
  for bounded session search. A metadata transaction replaces or removes the title
  row when the title changes.
- Checked SQLite backups are retained before migrations; corrupt databases are
  quarantined and restored from the newest valid backup when possible.

Publication order is deliberate: write and fsync a sibling temporary WAV,
rename and sync its directory, insert a pending row, transcribe, commit final
text and FTS, then delete the WAV in transcript-only mode. Startup marks active
sessions interrupted, sweeps only unowned audio, and drains pending rows. A
crash preserves every published chunk and loses only the currently open VAD
chunk on each channel.

## Privacy and permissions

Both app and worker carry `NSAudioCaptureUsageDescription`. macOS 14.2 is a
feature gate, not a new app-wide minimum. Onboarding includes a skippable,
explicit System Audio step; denial produces an actionable banner and link to
Screen & System Audio Recording settings.

The first tap a process opens blocks inside Core Audio until the user answers
the macOS System Audio prompt. Which call blocks varies by release (tap creation
on earlier releases, IO proc creation on current ones), so the 8 s setup-step
watchdog exempts both and the 120 s permission deadline bounds them. After 3 s
of connecting, Notetaker tells the user to answer the prompt.

Authorization and capture health are separate facts, and the probe reports both:

- **Permission** comes from the tap attempt, which is authoritative. Core Audio
  refuses an unauthorized tap at creation with `kAudioDevicePermissionsError`,
  so a tap that creates its aggregate device and starts its IO proc proves
  access. The host also queries `CGPreflightScreenCaptureAccess` first and calls
  `CGRequestScreenCaptureAccess` only when the app is not yet determined, so an
  already-authorized user is never re-prompted.
- **Capture readiness** (`captureReady`) means the tap started. **Audio flow**
  (`audioFlowing`) means a callback delivered samples inside a bounded 500 ms
  observation window. A granted tap on a silent Mac is healthy — `granted`,
  `captureReady: true`, `audioFlowing: false` — and is never reported as a
  permission failure.
- **`needsRelaunch`** covers the one contradiction: macOS reports the app as
  authorized but Core Audio still refuses the tap, meaning the grant has not
  reached this process image. The UI asks the user to quit and reopen Murmur
  rather than retrying silently.

Every probe writes a content-free terminal result to the `meeting` stream:
`meeting.permission_probe_started`, `meeting.permission_probe_finished` (TCC
state, permission, capture readiness, audio flow, relaunch), and
`meeting.permission_probe_failed`.

Each echo-cancellation transition also writes
`meeting.echo_cancellation_state_changed` with only the prior and current
state, typed reason, recovery episode and attempt, and meeting generation.
Audio, device identity, transcript text, and session IDs are excluded.

Meeting titles, title sources, and attendees follow the transcript privacy rule.
The structured-event sanitizer removes their fields recursively for every event
stream in debug and release builds. The remote shipper removes the same fields
again before upload and continues to drop the entire `meeting` stream. Meeting
metadata never enters diagnostics or stats.

Meeting traces contain only allowlisted lifecycle phase, channel, generation,
and stable error code. The sanitizer removes every other string in all builds.
The fleet log shipper additionally drops the entire `meeting` stream and
malformed JSONL, so neither transcript content nor session lifecycle leaves the
Mac.

## Validation

- `cargo test meeting -- --test-threads=1` covers the store, recovery,
  rendering, privacy sanitizer, and accelerated bounded-memory chunking.
- Protocol/helper tests cover v11 framing, channel identity, overflow, two
  independent rings under Loom, macOS gating, and typed permission failures.
- The native gate exercises signed-app permission attribution, start → first
  PCM on both channels → stop, and confirmed tap destruction.

## Non-goals

System-channel speaker refinement is optional and runs after capture. Auto-start,
cloud sync, translation, and caption overlays are not
part of meeting capture. Action items are derived
text only; Murmur does not execute, send, or sync them.
An explicit Calendar naming action is available in the
review workspace after capture; it does not touch the capture pipeline.
Optional meeting suggestions can offer Start Notetaker
for an in-progress Calendar call. Only accepting that prompt starts capture.
