# Diagnostic Log Shipping

Zero-config telemetry upload for production builds. A production install tails
its structured event log (`events.jsonl`)
and ships new lines to a central ingest endpoint. Normal development builds do
not ship or persist server-side history; old `X-Dev: 1` batches are
acknowledged and discarded. No user setup, UI, or permissions prompt is added.

## Privacy model

- Ordinary log shipping sends a filtered subset of the **structured event
  stream** shown in Settings → Diagnostics → Events, plus the install headers
  and input aggregate below. It excludes the meeting stream, debug and trace
  lines, and malformed JSONL. The structured sanitizer strips transcription
  and other content fields; keyboard events record only a bounded key class
  for keys other than the configured hotkey. Queued lines are re-sanitized
  before upload. `app.log` is local and is not the shipping queue.
- Installs are identified by a **random UUID** generated on first run and
  stored in `shipper_state.json`. Each batch also carries the **device name**
  (macOS Computer Name, falling back to the hostname), **macOS version**,
  **hardware model**, **chip/RAM/core count**, and **app version**. There is no
  separate username field; the machine name can itself include a person's name.
- The separate `/state` snapshot reports default-input availability, a bounded
  input count and whether it was capped, enumeration success, and app version.
  It reads the shared backend inventory cache, not microphone display labels
  or backend UIDs. It does not initiate device enumeration.
- Kill switch: launch with `MURMUR_LOG_SHIPPER=off` in the environment.
- App versions up to 0.52.2 shipped keyboard events whose fields named the
  typed key (`KeyPress(KeyI)`, `Some(Num4)`). The receiver replaces those rdev
  forms, wherever they appear in a value or summary, with a content-free
  `non_hotkey_key` class before storing anything, redacts typed-character name
  fields, and keeps only configured hotkey names (modifiers, `Function`,
  F1-F20). A
  one-shot scrub tool applies the same rule to history stored earlier (see
  [infra/log-receiver/README.md](../../infra/log-receiver/README.md#typed-key-identity-sanitization-and-scrub)).

### Explicit one-shot dictation capture

Settings → Diagnostics → Dictation provides a separate exception for a problem
that cannot be diagnosed from content-free events. The user must confirm an
arm for the next accepted live dictation. The arm expires after 10 minutes,
can be revoked until a recording claims it, and is consumed by exactly one
recording. Imported files and other microphone features cannot claim it.

The completed capture is written outside `events.jsonl` in a 0700 directory as
one 0600 JSON file. Raw and final text are independently capped at 8 KiB, only
the three newest captures are kept, and files expire after seven days. The
normal terminal event remains the exact five-field content-free object it was
before this feature; when no arm exists, the capture path has no effect on the
event bytes.

Review is local. Upload requires a second confirmation after the exact content
is visible. The client makes one in-memory POST to `/murmur/private-capture`;
it does not add the body to `events.jsonl`, the shipper offset, a retry queue,
or logs. A failed upload leaves only the existing local copy. The receiver uses
its receipt time for a seven-day expiry, keeps at most three per install, and
stores the file separately from raw events and SQLite. Ordinary install pages
show metadata and a link only. Exact text appears only on a separate no-store
review page behind Cloudflare Access. The page shows the device capture time,
upload time, and server expiry time, and keeps both transcript fields collapsed
until the operator reveals them. Deletion is CSRF-protected and durably synced.
The public nginx host exposes the exact upload route only, not review or
deletion.

## Server-armed hang diagnostics (`hang_diagnostics.rs`)

Dormant on every install by default. The receiver's `/ingest` success reply
carries `{"diagnostics": bool}` per install UUID (armed by listing the UUID in
`~/murmur-logs/diag-installs.txt` on the receiver; no restart needed). Only on
an armed install, a capture attempt that reaches half its budget without first
PCM gets a native stack `sample` of the hung worker, and after the confirmed
kill a single bounded text bundle — worker stack, the system audio graph
during the hang and again after the kill, Murmur internal audio owners, 90s of
coreaudiod unified log, audio/Bluetooth topology, process list, power
assertions, installed HAL plug-ins — is uploaded to
`POST /bundle`. This content names devices and installed software, so an
install must only be armed with its owner's agreement. Disarming is
server-side; the client sees it in the next successful ingest reply. Arming is logged
loudly in the armed install's own event stream.

An armed install's ingest reply may also carry `collect_now: <epoch>`
(receiver `collect-now.txt`, lines of `uuid epoch`): an epoch greater than
any already honored triggers exactly one immediate probe-bundle collection
(no hang required). The epoch chooses only *when* a collection runs — *what*
runs is the compiled-in, read-only probe list (process table, power
assertions, and the standard bundle sections); the client never executes
server-supplied text. The last honored epoch is process-lifetime state, so
clear the install's `collect-now.txt` line once its bundle arrives to avoid
a re-collection on the next app launch.

Three sections (`audio_graph_snapshot.rs`) name the blocker rather than only
the machine. The graph content is the public Core Audio HAL's process objects
(PID, resolved executable name, and the `IsRunning`/`IsRunningInput`/
`IsRunningOutput` flags), taps (object ID and UID), and devices (name,
transport type, `DeviceIsRunningSomewhere`, and — for aggregates — the
`FullSubDeviceList` CFArray count):

- **system audio graph (during hang)** — observed *before* the hung worker is
  killed. This is the section that matters: the field evidence says the
  blocker frequently clears the moment the killed client's transport tears
  down, so a post-kill-only graph would routinely show an already-drained
  queue. The observation is taken once at the capture timeout, cached by
  capture ID, and claimed here rather than re-queried, so an armed install
  never runs two competing probes for the same attempt. If no live observation
  finished in time the section says so explicitly instead of implying one was
  taken.
- **system audio graph (after kill)** — a fresh observation at collection
  time. The difference between the two is itself evidence about who held the
  engine queue.
- **murmur internal audio owners** — what Murmur itself holds at collection
  time: capture lifecycle phase/owner, microphone preview, meeting capture and
  its ASR flags, dictation, file transcription, and
  model-runtime lifecycle. Every read goes through `MutexExt::try_lock_or_recover`
  and reports `<busy>` on contention rather than waiting, so the probe never
  joins the queue it is describing.

Because a wedged `coreaudiod` also blocks the HAL property reads themselves,
every query runs on a dedicated throwaway thread behind a two-second deadline;
on expiry the thread is abandoned and the section reads `<audio graph query
timed out after 2s>`, which is itself the evidence. A probe thread that cannot
be started at all is reported distinctly, never as an observed wedge. None of
this runs on the capture supervisor thread or gates the fallback/kill
sequence. Object lists are capped before allocation, and per-value text and
each whole section are capped independently.

The same observation's content-free counts also appear in the bundle's `hang
context` header and ship from **every** install as the
`audio.system_audio_graph_observed` structured event (see
[events reference](../reference/events.md#structured-logging)). Unarmed
installs compute only those counts — the identity-bearing report is never
rendered, and the `ps` name resolution never runs.

## Architecture

```
events.jsonl  ──(log_shipper.rs, every 60s)──▶  POST https://georgenijo.com/murmur/ingest
                                                   │  Cloudflare Tunnel → nginx (127.0.0.1:8601, opti)
                                                   ▼
                                    murmur-logs.service (127.0.0.1:8600)
                                                   │
                                                   ▼
                         ┌──────────▶ ~/murmur-logs/<install-uuid>/events.jsonl
                         │             (sealed at 200 MiB into sealed/*.jsonl.gz)
                         │                         │
                         │            recovery/export + hourly watch
                         │                         ▼
                         │              capture-watch.json
                         │
                         └──────────▶ events.sqlite3 (WAL + FTS5)
                                                   │
                                                   ▼
                              Access-protected historical dashboard search
```

The private one-shot path runs beside this diagram, never through it:
`local private capture → explicit reviewed POST → private-captures/<id>.json`.

### Shipper (`app/src-tauri/src/log_shipper.rs`)

- Spawned from `lib.rs` setup; first tick 15s after launch, then every 60s.
- Persists a byte offset in `shipper_state[.dev].json` next to the log. The
  offset only advances after a 2xx response, so **the JSONL file is the retry
  queue** — offline or endpoint-down means the batch is retried next tick.
- Follows the runtime rotation in `telemetry.rs`. `events.jsonl` rotates while
  the app is running once it reaches 5 MB, keeping `events.jsonl.1` and
  `events.jsonl.2`. A rename preserves a file's identity, so the state file stores
  the **identity** of the file the offset points into next to the offset: device,
  inode, and birth time. The inode alone is not enough, because a deleted file's
  inode can be reused by an unrelated new file; the birth time tells the
  incarnations apart, so a saved offset is never applied to the wrong file. Each tick
  finds that file among the current log, `.1`, and `.2`, drains its tail, then
  walks forward through every newer generation to the current file. A second
  rotation before the first was drained therefore loses and repeats nothing:
  the file being read is now `.2`, `.1` is shipped whole, then the current
  file. Files are opened once and read through the handle, so a rotation during
  a read cannot apply an offset to the wrong file. Rotated generations are
  shipped in batches of at most 1 MB like the live file.
- If the newest rotated file is drained but no newer file exists yet (the app
  could not create the fresh `events.jsonl`), the shipper keeps that file's
  identity and end-of-file offset instead of resetting, so a later generation is
  still reached even if it rotates again before shipping resumes.
- If the saved file no longer exists (three or more rotations, or Clear logs),
  the oldest surviving file ships from the top. Only lines in the deleted file
  are lost. State saved by older builds has no file identity; it falls back to comparing
  the offset with the current file length (offset past the end means the file was
  rotated to `.1`) and adopts the identity on the next caught-up tick.
- Batches are cut at line boundaries, max 1 MB per POST, max 8 POSTs per tick.
- Audio `/state` delivery reads the shared backend inventory aggregate and
  sends it only when it differs from the last successful snapshot. The
  inventory owns refresh at startup, on device changes, and through its
  periodic fallback. It defers enumeration while capture owns the audio path.
- Auth is a static bearer token baked into the binary — spam control for the
  public URL, not a security boundary.
- Normal dev builds do not ship. The receiver acknowledges and discards
  `X-Dev: 1` batches from older builds so their local retry offsets can advance
  without adding development noise to the fleet.
- `MURMUR_LOG_ENDPOINT=<url>` overrides the endpoint for testing.
- `MURMUR_PRIVATE_CAPTURE_ENDPOINT=<url>` enables the explicit private upload
  in a development build. Without that override, development uploads are
  disabled.

### Receiver (opti)

- `/home/george/murmur-logs-receiver.py` — stdlib-only Python HTTP server on
  `127.0.0.1:8600`, run by systemd unit `murmur-logs.service` (user `george`),
  on the fleet node `opti` (a Dell Optiplex on the tailnet with no public
  IP).
- Validates the bearer token, install ID, and complete bounded batch before any
  mutation. Each production event receives an install-scoped canonical hash.
  New hashes are inserted in one SQLite transaction, corresponding JSONL lines
  are appended and fsynced, and the database commits before a 2xx response.
  Exact retries are no-ops in both stores. Busy, quota, disk-full, corruption,
  archive, or commit failure returns non-2xx so the shipper offset stays put.
  The caps are 8 MiB/request, a 200 MiB live JSONL file per install, 10 GiB raw
  total (counting compressed sealed segments), 150 installs, and 10 GiB SQLite;
  history is never auto-deleted. A batch that would push the live file past
  200 MiB first seals it into an immutable, verified gzip segment and continues
  on a fresh live file, so a busy install keeps ingesting instead of stalling
  at the cap.
- SQLite uses migrations, request-scoped connections, foreign keys, WAL,
  bounded busy wait/cache/WAL size, startup integrity checking, indexed event
  fields, and FTS5 over summary text. Raw JSONL (sealed segments followed by
  the live file) remains the exact recovery/export source.
- Adds a bounded `ingest_app_version` annotation from the app-version request
  header to each accepted production event. This is receiver-side attribution
  from an existing header, not a new client-collected field. Historical lines
  remain untouched and are treated as an `unknown` non-comparable cohort.
- Exposed at `https://georgenijo.com/murmur/ingest` via a Cloudflare Tunnel
  (`opti-murmur`) that forwards `georgenijo.com` to a local nginx site on
  `127.0.0.1:8601`, which proxies the `/murmur/*` paths to the receiver.
  There is no direct public listener — `opti` has no public IP. Health:
  `/murmur/healthz`. See [infra/log-receiver/README.md](../../infra/log-receiver/README.md)
  for the full tunnel/nginx setup.
- The ingest token is in fleet secrets: `fleet secret get murmur-log-ingest-token`.

## Fleet dashboard

`https://murmur.georgenijo.com` (Cloudflare Access, george.nijo8@gmail.com
only) — one row per install stream with device name, OS, version, event count,
and freshness. Each installation page leads with a **Plain-English health**
summary for microphone capture, shortcuts, dictation, updates, and transforms.
Repeated equivalent problems are grouped with occurrence counts, and ordered
evidence distinguishes automatic recovery from an unresolved failure. Raw
events remain available in an expandable technical timeline and as exact
latest-200, latest-500, or complete JSONL downloads. Served by the same receiver
process.

After a bounded resumable backfill and content-free per-install reconciliation
prove the SQLite projection, the dashboard switches its production history
reads from JSONL to SQLite. Operators can filter by install/device, UTC or
Eastern date range, receiver-observed app version, level, stream, and bounded
FTS5 summary terms. A dedicated full-history warning/error view uses the same
stable `(timestamp, event_id)` keyset cursor, including when timestamps are
identical; offset pagination is never used. Cursors are signed and bound to the
exact filter set, parameters are strictly bounded, and every rendered event or
metadata value is escaped. A retained object without a valid event timestamp is
reported as untimed during reconciliation and remains searchable, using its
bounded receiver/backfill receipt time only for ordering and date filtering.

The readiness flag defaults off and can be enabled only by a successful
reconciliation command. Raw latest-200/latest-500/full downloads and
LLM-ready latest-200/latest-500 reports keep reading JSONL, so rollout and
query-store rollback do not change their bytes or privacy boundary.

The current `/state` body contains four aggregate microphone fields plus a
bounded app version. The receiver validates the complete current shape, drops
the redundant body version (the authenticated request metadata already carries
it), and persists only the four aggregate fields and receiver timestamp.

The per-install **quick info** table shows two retained-log activity metrics:
**Last activated** is the newest dictation-owned `audio.capture_ready` event
that proves microphone audio became ready, while **Last successful
transcription** is the newest `pipeline.dictation_terminal` success with a
positive character count. The old native-ready/completed codes remain bounded
historical fallbacks. Start requests,
failed initialization, cancelled/no-speech runs, empty output, and imported-file
transcription do not advance those metrics. Each value includes relative age and
an exact Eastern timestamp. The receiver scans the complete retained JSONL with
a strict per-record memory bound, independent of the visible latest-200 event
window; an absent match is reported as not found in the retained log.

Each install page also offers latest-200 and latest-500 **LLM-ready Markdown**
reports. The versioned `murmur-fleet-llm/v1` format includes bounded device and
microphone-state context, current health, deduplicated findings, and the original
event sequence normalized into compact JSON bullets. Recognized stable codes and
constant legacy summaries receive deterministic plain-English meanings; unknown
events remain explicitly unmapped with bounded source context.

The report tells an analyzing model to treat every event field as untrusted
telemetry rather than instructions. This is prompt-injection hardening, not a
claim that event text is trusted: operators should attach the report as
diagnostic data and ask the model to prioritize Action/Watch findings, correlate
the ordered sequence, and cite event codes in its diagnosis.

### Scheduled capture-startup watch

`murmur-capture-watch.timer` runs an hourly, stdlib-only, line-by-line scan of
the retained production JSONL. Its versioned report groups only privacy-safe
capture metrics by install and receiver-observed app version:

- dictation readiness `startup_ms` p50/p95;
- post-stop latency: the `pipeline.dictation_completed` `total_ms` p50/p95,
  covering Murmur's processing interval after it accepts the stop;
- the stop-to-delivery target verdict for successful 1 to 15 second
  dictations, with p50 below 1,000 ms and p95 below 2,000 ms;
- active initialization timeouts split by stable backend and
  `last_setup_step`;
- fallback and both-backends-failed counts;
- ready-recording counts for the five most recent completed attempted
  dictation sessions per cohort;
- per-recording request → accepted → ready → stop-handoff → terminal counts,
  bounded terminal outcomes, stage drop-off, and missing/duplicate terminals.

The watch alerts when a newest comparable cohort (at least five readiness
samples) has a p50 above twice the best retained earlier eligible cohort on the
same install. Anchoring to that healthy baseline keeps an equally slow later
release from masking an unresolved regression. It also alerts when the latest
version cohort with a completed attempted dictation session has two zero-ready
outcomes among its five most recent attempts. A newer healthy cohort supersedes
an older failed cohort, and enough later healthy attempts age failures out of
the window. An app session is delimited by `startup_baseline`; idle launches,
transform captures, and the currently open session cannot create a zero-ready
verdict or a missing-terminal alert. Lifecycle records join only the app-session
boundary and positive `recording_id`; timestamps and free-form summaries are
never correlation keys. Audio lifecycle records must carry
`owner_kind: "dictation"`, so other microphone owners cannot contaminate the
funnel. The same exact owner gate applies to startup samples, backend timeouts,
fallbacks, and both-backends-failed counters, so preview, query, transform, and
`microphone_benchmark` events remain visible in raw technical logs without
changing dictation health denominators. Closed sessions are reduced into
aggregate counters, leaving only the currently open session's per-attempt
correlation state in memory.

Post-stop latency samples apply the same trusted install, app-session, and
version cohort boundaries as the lifecycle report. The watch retains a
`total_ms` value only while a `startup_baseline` session is open and the
event's receiver-observed version matches that session's version. Both
`recording_id` and `char_count` must be positive, and the producer emits the
completion code only for a successful pipeline outcome. Empty completions and
partial text from interrupted pipelines remain neutral metrics and do not skew
the successful cohort. A completion observed before any baseline
(pre-baseline), one whose version disagrees with the open session (a
late-arriving batch stamped for an already-closed session, i.e. cross-session),
or a malformed, negative, non-finite, or out-of-range (`> 300000` ms)
`total_ms` is dropped rather than guessed. No transcript text is read or
retained. Samples are bounded to the newest 500 per cohort, matching the
startup-sample retention window; the report also carries the total observed
count so silent truncation stays visible.

The target cohort is a subset of those successful samples. `audio_secs` must
be between 1 and 15 seconds, inclusive. A cohort needs at least 20 target
samples before the watch reports a verdict because nearest-rank p95 is not
useful below that count. The target is strict: p50 must be below 1,000 ms and
p95 must be below 2,000 ms. The latest eligible app-version cohort on an
install raises `post_stop_latency_target_missed` when either percentile misses.
The `unknown` and `overflow` version cohorts never receive a target verdict.
Shorter, longer, missing, malformed, and non-finite durations remain visible
in the all-successful metric but cannot decide the target.

The cohort deliberately includes every shipped local transcription model and
both clipboard-only and automatic-paste delivery. Release telemetry does not
retain model names or classify the delivery setting. Mixing those settings
makes this a broad product target, not a model comparison. Use the local
production comparison in Diagnostics for exact model, runtime, microphone,
and configuration cohorts.

#### Press-to-paste cohort (#487)

`pipeline.dictation_completed` also carries three content-free cohort facts:
`release_to_paste_ms` (native key release of the accepted keyboard stop, a
hold release or a double-tap's stop-key release, to the instant the native
paste event was posted; the same value as the local `releaseToPaste`
Diagnostics stage for a posted paste), `default_model` (the
run used the new-install default model, `parakeet-tdt-0.6b-v3-coreml`), and
`auto_paste_posted` (Murmur posted the native paste event, rather than a
clipboard-only delivery). The model name itself is still stripped from release
telemetry; only the boolean leaves the Mac. `release_to_paste_ms` is omitted,
never zero, when an overlay click or silence auto-stop wins the stop (even
after a hold release was stamped), when no key release was stamped for the
stop (a main-window button), when no paste was posted
(clipboard-only, refused, failed or stopped delivery), and for unconfirmed
delivery.

The watch keeps a press-to-paste subset of the target cohort: an eligible
1 to 15 second target sample that also has a valid `release_to_paste_ms`
(0 to 300,000 ms) and exact `true` for both booleans. Older builds without the
fields never join it. The report adds `press_to_paste_sample_count`, `_total`,
`_truncated`, `_p50_ms`, `_p95_ms` and `press_to_paste_verdict`, judged with the
same 20-sample floor and strict p50 < 1,000 ms / p95 < 2,000 ms thresholds,
bounded to 500 samples per cohort. The dashboard appends the subset to each
stop-to-delivery row when present. It is measurement-only: no alert kind
exists until a baseline from the new fields is read out. It ends at the native
paste post, before any post-paste settle, cleanup or idle emit, and does not
prove that the target app consumed the paste.

The `total_ms` timer starts after Murmur accepts the stop and enters processing,
immediately before capture teardown and 16 kHz resampling. It ends after the
transcription pipeline and the configured clipboard or paste delivery attempt.
It excludes earlier UI or hotkey dispatch and the delivery-target snapshot.
The metric records Murmur's delivery attempt. For automatic paste it ends after
Murmur posts the native paste event, but it does not prove that the target
application consumed the paste.

The target was adopted from the retained v0.42.0 production baseline on
2026-09-09. The 51 eligible dictations across two installs ran from
2026-09-08T17:01:35Z through 2026-09-09T07:54:24Z. Their combined nearest-rank
p50 was 112 ms and p95 was 140 ms. The per-install cohorts were 33 samples at
112/145 ms and 18 samples at 112/140 ms. The first cohort meets the 20-sample
verdict floor and the second remains preliminary. The combined result meets
both targets. The watch continues to judge each install and version separately
so one machine cannot hide another machine's regression.

Reports contain no raw event summaries, device fields, content, paths, or free
form errors. Backend/setup-step values are allowlisted (including the explicit
pre-native-call `none` setup step) and unknown values collapse to `unknown`.
Memory is bounded to the newest 500 startup samples, 500 all-successful
post-stop samples, 500 target-cohort samples, and five attempted-session
outcomes per cohort. Ready counts at or above 20 share one capped tail bucket.
Each install has at most 64 explicit versions; excess versions collapse into a
non-comparable `overflow` cohort. The report is atomically replaced at
`~/murmur-logs/capture-watch.json`. An alert also makes the one-shot exit
nonzero for systemd and journal visibility. The protected dashboard lists the
all-successful p50/p95 plus the target cohort's sample count, percentiles, and
`met`, `missed`, or `insufficient_data` verdict. The post-stop target is
independent of the existing startup p50 regression threshold.

The same line-by-line pass also evaluates the versioned
`murmur-reliability-slo/v2` report from contract-v1 events. Only native
dictation requests with exact numeric `slo_contract: 1` can enter the report.
Historical requests without the marker remain useful to the legacy capture
funnel but cannot enter a weekly SLO or make a pre-contract week pass.

The evaluator recomputes the current partial ISO week and the previous eight
complete Monday-to-Monday UTC weeks from the full retained log on every run.
This deliberate full rescan lets a late-arriving event repair its original
week; the atomically replaced `reliability_slo` subtree is the persisted rolling
result. Its policy is:

- at least 200 eligible requests are required for a complete week's sufficient
  sample;
- at least 99.5% of eligible requests, including missing-ready and failed
  attempts, must reach the first matching retained-PCM readiness event within
  400 ms of the request timestamp;
- a stable microphone-permission-prompt record excludes that attempt from the
  startup denominator. It remains in requested/accepted/ready/terminal,
  state, and actionable-presentation counts, so a prompt cannot hide a stuck
  state or unpresented failure;
- a non-prompt `user_cancelled_starting` terminal before 400 ms excludes that
  attempt from the startup denominator because the user ended the observation
  before the target deadline. The evaluator reports this exclusion separately
  and still includes the attempt in requested, accepted, terminal, state, and
  cancellation counts. A cancellation at or after 400 ms remains an SLO miss,
  as do capture failures, missing readiness, and readiness after 400 ms;
- a `Recovering` or `Processing` interval that exits before the next startup is
  `self_recovered`; one still open at the next `system.startup_baseline` is
  `restart_required`; an interval still open at the end of the full scan, or
  one with malformed/orphan transition evidence, is `indeterminate`. Durations
  are reported for valid closed intervals, but there is no invented time
  threshold that turns a slow self-recovery into a restart;
- capture-initialization and runtime-interruption failures require their exact
  actionable presentation pair. A stop failure is covered only by a correlated
  cleanup-stalled/restart-app presentation; fast stop failures without that
  real UI evidence and pipeline failures fail the presentation clause.

An exact contract-v1 request whose timestamp is malformed or in the future
cannot be assigned to an invented week. Valid history older than the retained
weekly horizon expires normally and is not an integrity error.
The report instead increments the bounded aggregate
`integrity.unassigned_contract_requests` count, marks source integrity
`indeterminate`, forces the two-week proof false, and raises the outer capture
watch alert. Attempts or per-attempt event evidence beyond the evaluator's
fixed memory/cardinality bounds increment the separate aggregate
`integrity.overflowed_events` count and have the same fail-closed effect. These
integrity counts have no install or event-content breakdown. Every malformed
JSON or non-object line in the retained `events.jsonl` scan increments bounded
`integrity.malformed_source_lines`; any nonzero count also makes integrity
indeterminate and blocks the two-week proof. Because each run is a full scan,
a concurrently partial final line self-heals after the writer completes it.

A correlated accepted/ready/prompt/terminal/presentation/state record with a
malformed timestamp or a timestamp later than the evaluation instant cannot
supply healthy evidence early. The evaluator ignores that record's claimed
lifecycle effect, increments the bounded weekly
`invalid_evidence_timestamps` count, and makes the request week indeterminate.
This prevents future evidence from curing an otherwise open or failed attempt.

Every week carries `sample_status` (`partial`, `below_minimum`, or
`sufficient`), a verdict, bounded reason codes, denominator/outcome/actionable
counts, startup p50/p95/max, and aggregate state-interval counts/durations. A
partial week is always `insufficient`. Complete weeks prefer
`indeterminate`, then `fail`, then below-minimum `insufficient`; only a
sufficient, contradiction-free week meeting every clause can `pass`. The
two-week finish line becomes true only when the newest two complete weeks both
pass. The newest non-insufficient complete verdict controls the outer watch: a
failure or indeterminate result raises the status and the `--fail-on-alert`
service exit until a later decisive pass supersedes it. Intervening
insufficient weeks remain visible and cannot mask or clear that evidence.

Per-install IDs remain internal join keys. The published
`reliability_slo` subtree and dashboard are aggregate-only and contain no
install UUID, device label/UID, app version, transcript/audio, path, bundle ID,
raw event summary, or free-form error. The dashboard shows the current and two
newest complete windows, their verdict/sample status, supporting counts,
latency distribution, state evidence, bounded integrity/reason counts,
actionable-presentation coverage, and whether two consecutive complete weeks
pass. The renderer strictly validates the exact nested schema, window sequence,
numeric bounds, and cross-field equations before displaying a verdict; a
truncated or contradictory local report falls back to a diagnostic card.

### Operator event semantics

High-value producers attach an allowlisted, privacy-safe `event_code` inside
the structured `data` object. Examples include
`audio.capture_backend_timeout`, `audio.system_audio_graph_observed`,
`audio.fallback_started`,
`audio.capture_ready`, `audio.capture_failed`,
`audio.permission_prompt_changed`, `pipeline.dictation_state_changed`,
`pipeline.dictation_presentation`,
`audio.device_reresolution_started`, `audio.input_resolution_observed`,
`keyboard.listener_silent`, `pipeline.dictation_terminal`,
`transform.pass_outcome`, and `updater.install_failed`.

The dashboard maps those stable codes plus bounded fields to operator-facing
language. A bounded compatibility table recognizes the corresponding constant
summary strings in historical JSONL. Unknown events are never guessed: warnings
and errors remain visible as technical events with their original escaped
summary and data.

`audio.input_resolution_observed` is a strict, content-free proof record for a
live backend attempt. Its allowlist is limited to `event_code`, `capture_id`,
`owner`, `owner_kind`, `backend`, `resolution_pass` (1–3), `backend_attempt`
(1–2), `microphone_mode`, `input_enumeration_ok`, `requested_present`,
`requested_present_known`, `input_device_count` (capped at 256),
`input_device_count_capped`, and `default_input_available`. Cross-field
contradictions reduce the event to `event_code` only in both debug and release
builds. `owner_kind` is an exact enum that includes the content-free
`microphone_benchmark` diagnostic owner; accepting that owner does not make its
selected device ID or display name part of the event. The sanitizer never
accepts microphone IDs or names, the default device's ID, raw errors, paths,
content, or arbitrary extra fields. The summary is the constant “Microphone
input resolution observed”.

Health conclusions are limited to the loaded event window. A fallback is shown
as recovered only when later readiness for the same audio owner proves it;
otherwise the outcome remains degraded or unknown. Listener silence is
diagnostic rather than proof of failure because an idle or sleeping Mac also
produces no global keyboard callbacks.

## Reading the logs

```bash
tailscale ssh george@opti "ls /home/george/murmur-logs/"          # installs
tailscale ssh george@opti \
  "tail -20 /home/george/murmur-logs/<uuid>/events.jsonl"        # tail one
```

`meta.json` in each install dir records the last seen app version.

## Failure modes

| Failure | Behavior |
|---|---|
| opti / tunnel down / offline | POSTs fail silently; offset holds; retry every 60s. Data older than the ~15 MB rotation window (current + `.jsonl.1` + `.jsonl.2`) is lost if the outage outlives it. |
| Endpoint URL changes | Old binaries keep using the old URL unless launched with an endpoint override or updated to a build with the new constant. |
| Install's live file reaches 200 MiB on server | Receiver seals it into a compressed `sealed/` segment and appends to a fresh file; nothing is deleted. `507` remains only for the 10 GiB raw total, install count, or SQLite quota. |
| SQLite busy, quota, disk full, corruption, archive fsync, or commit failure | Receiver returns non-2xx and never acknowledges a partial batch. JSONL is truncated back after a failed pre-commit append; the client retries from the same offset. |
| Query-store reconciliation fails | Indexed dashboard reads stay disabled; ingest continues dual-writing and the protected dashboard stays on raw JSONL until the mismatch is investigated. |
