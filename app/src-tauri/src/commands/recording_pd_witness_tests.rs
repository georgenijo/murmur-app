//! Stage 1 shell-level characterization tests for the preserved defects (PDs)
//! no Stage 0b golden witnesses (plan §6 Stage 1 exit, C7.0, C9.4).
//!
//! Each test drives today's commands through the Stage 0a `DictationHost`
//! seam and the Stage 0b harness (`recording_golden_harness.rs`), reproduces
//! one preserved defect from the C7.1 allowlist, and asserts what the code does
//! today, which is the defect. A test that starts failing without a behaviour
//! change on purpose means the defect moved or was fixed; a fix deletes the PD
//! row and its test in the same PR (C7.0).
//!
//! Ordering is by causal barriers only (hand-polled futures, gates, supervisor
//! hold points, hooks that run where production reaches a port). There is no
//! clock and no sleep. `MURMUR_GOLDEN_REPEAT=N` runs each body N times.
//!
//! The PD → test map lives in `recording_pd_witness_map.md` and is checked by
//! `pd_witness_map_is_complete_and_names_real_tests`.
#![cfg(test)]

use super::golden_harness::*;
use super::golden_tests::{cancelled, recording, sub};
use super::*;

// -------------------------------------------------------------- helpers

pub(super) fn position(trace: &[String], line: &str) -> usize {
    trace
        .iter()
        .position(|entry| entry == line)
        .unwrap_or_else(|| panic!("`{line}` is missing from the trace:\n{}", trace.join("\n")))
}

pub(super) fn count(trace: &[String], line: &str) -> usize {
    trace.iter().filter(|entry| *entry == line).count()
}

/// Count of `line` strictly after the first `anchor` line.
fn count_after(trace: &[String], anchor: &str, line: &str) -> usize {
    count(&trace[position(trace, anchor) + 1..], line)
}

const IDLE_EMIT: &str = "emit recording-status-changed \"idle\"";
const SET_PROCESSING_FALSE: &str = "keyboard.set_processing false";

/// Run a sub-run once per `MURMUR_GOLDEN_REPEAT` repetition.
pub(super) fn repeat(sub_run: &SubRun) {
    for _ in 0..repeat_count() {
        run_sub_run(sub_run);
    }
}

fn status(world: &Arc<World>) -> DictationStatus {
    world.state().app_state.dictation.lock_or_recover().status
}

fn start_reply(world: &Arc<World>) -> Result<serde_json::Value, String> {
    let mut start = world.start();
    let reply = complete(&mut start);
    world.reply("start", &reply);
    reply
}

fn stop_reply(world: &Arc<World>, expected: Option<u64>) -> Result<serde_json::Value, String> {
    let mut stop = world.stop(expected);
    let reply = complete(&mut stop);
    world.reply("stop", &reply);
    reply
}

fn audio_recovering(state: &str) -> Result<serde_json::Value, String> {
    Ok(serde_json::json!({ "type": "audio_recovering", "state": state }))
}

/// A dictation in `Processing` with its pipeline parked at the `pipeline`
/// gate: the stop command is the returned, pending future.
fn processing_with_the_pipeline_running(
    world: &Arc<World>,
) -> Fut<Result<serde_json::Value, String>> {
    recording(world);
    world.knobs().stop_result = Ok(16_000);
    world.close_gate("pipeline");
    let mut stop = world.stop(None);
    assert!(poll_once(&mut stop).is_pending());
    world.note("the pipeline is running for id 1: status is Processing");
    assert_eq!(status(world), DictationStatus::Processing);
    stop
}

// ------------------------------------------------- PD-3 (S7 half)
// C7.1 PD-3, rows R202.3 / R202.4: the stop's missing-context branch writes the
// status conditionally but runs `set_processing(false)` and the `idle` emit
// unconditionally (recording.rs, the `None` arm after `active_context`).

/// R202.3: the context is gone while status is still Processing.
fn pd03_s7a_missing_context_in_processing(world: &Arc<World>) {
    recording(world);
    let clearer = Arc::clone(world);
    world.on("keyboard.stop_gesture_take_for", move || {
        assert!(clearer.state().app_state.clear_active_context(1));
    });
    let reply = stop_reply(world, None);
    assert_eq!(
        reply,
        Err("Missing dictation context for recording 1".to_string())
    );
    let trace = world.trace();
    let after = "keyboard.stop_gesture_take_for 1";
    assert_eq!(count_after(&trace, after, SET_PROCESSING_FALSE), 1);
    assert_eq!(count_after(&trace, after, IDLE_EMIT), 1);
    assert!(trace.contains(&"~ terminal 1 PipelineFailure/MissingContext".to_string()));
    assert_eq!(status(world), DictationStatus::Idle);
}

/// R202.4: a supervisor `Idle` (PD-7) already restored Idle and emitted
/// `idle`; the stop's missing-context branch emits `idle` and clears the
/// keyboard gate again. Two `idle` emits for one recording, and the stop's own
/// terminal loses to the supervisor's.
fn pd03_s7b_missing_context_after_a_supervisor_idle(world: &Arc<World>) {
    recording(world);
    let supervisor = Arc::clone(world);
    world.on("keyboard.stop_gesture_take_for", move || {
        supervisor.notify(1, AudioLifecycleEvent::Idle)
    });
    let reply = stop_reply(world, None);
    assert_eq!(
        reply,
        Err("Missing dictation context for recording 1".to_string())
    );
    let trace = world.trace();
    assert_eq!(
        count_after(&trace, "supervisor.notify 1 Idle", IDLE_EMIT),
        2
    );
    assert_eq!(
        count_after(&trace, "supervisor.notify 1 Idle", SET_PROCESSING_FALSE),
        1
    );
    assert_eq!(
        world
            .state()
            .app_state
            .dictation_telemetry
            .terminal_for_test(1),
        Some((
            DictationTerminalOutcome::PipelineFailure,
            DictationErrorCode::RuntimeFailure
        ))
    );
    assert_eq!(status(world), DictationStatus::Idle);
}

#[test]
fn pd03_stop_missing_context_runs_unconditional_idle_effects() {
    repeat(&sub(
        "PD-3 S7 R202.3",
        pd03_s7a_missing_context_in_processing,
    ));
    repeat(&sub(
        "PD-3 S7 R202.4",
        pd03_s7b_missing_context_after_a_supervisor_idle,
    ));
}

// ----------------------------------------------------------------- PD-5
// C7.1 PD-5, rows R207.2 / R209.2: a supervisor event for the current id in a
// status the arm does not expect claims `Superseded/StaleOwner` for a live
// recording, and the stop's later terminal loses.

fn pd05_finish(world: &Arc<World>, mut stop: Fut<Result<serde_json::Value, String>>) {
    assert_eq!(
        world
            .state()
            .app_state
            .dictation_telemetry
            .terminal_for_test(1),
        Some((
            DictationTerminalOutcome::Superseded,
            DictationErrorCode::StaleOwner
        ))
    );
    assert_eq!(status(world), DictationStatus::Processing);
    world.open_gate("pipeline");
    let reply = complete(&mut stop);
    world.reply("stop", &reply);
    assert_eq!(
        reply,
        Ok(serde_json::json!({
            "state": "idle", "text": "scripted transcript", "type": "transcription"
        }))
    );
    // The recording succeeded, but the ledger kept the stale-owner terminal.
    let trace = world.trace();
    assert_eq!(
        trace
            .iter()
            .filter(|line| line.starts_with("~ terminal 1 "))
            .count(),
        1
    );
    assert_eq!(
        world
            .state()
            .app_state
            .dictation_telemetry
            .terminal_for_test(1),
        Some((
            DictationTerminalOutcome::Superseded,
            DictationErrorCode::StaleOwner
        ))
    );
}

/// R209.2: `Recovering{DeviceChanged}` while a stop's pipeline is running.
fn pd05a_recovering_event_while_processing(world: &Arc<World>) {
    let stop = processing_with_the_pipeline_running(world);
    world.notify(
        1,
        AudioLifecycleEvent::Recovering {
            reason: AudioCancelReason::DeviceChanged,
        },
    );
    pd05_finish(world, stop);
}

/// R207.2: a `Ready` for the current id while a stop's pipeline is running.
fn pd05b_ready_event_while_processing(world: &Arc<World>) {
    let stop = processing_with_the_pipeline_running(world);
    world.notify(1, AudioLifecycleEvent::Ready);
    pd05_finish(world, stop);
}

#[test]
fn pd05_supervisor_events_for_the_current_id_claim_superseded() {
    repeat(&sub("PD-5 R209.2", pd05a_recovering_event_while_processing));
    repeat(&sub("PD-5 R207.2", pd05b_ready_event_while_processing));
}

// ----------------------------------------------------------- PD-6 (b)
// C7.1 PD-6 (b), rows R204a.2 / R102.3: a pipeline guard whose id is still
// current writes Idle again over an Idle the user's cancel already wrote,
// before the sealed stop's `CleanupFinished`. The golden scenarios 5 and 9
// witness (a), the re-write over Idle. The fake pipeline holds the real
// `IdleGuard`, so the guard itself does the write. Its `Recovering` variant
// (R204a.3: the guard overwriting a `Recovering` that R101.12 published while
// cleanup was pending) is gone with the PD-18 / PD-19 fix: R101.12 writes no
// status, and nothing else makes `Recovering` current while a pipeline runs
// (R209.2 leaves a `Processing` status alone), so the row is kept only by its
// unit test (`r204a_1_to_4_the_guard_writes_idle_on_an_id_match_whatever_the_status`).
//
// The schedule uses only events production can send. A supervisor `Idle` for
// the sealed attempt is not one (`finish_attempt` sends `Idle` only when no
// recording was delivered, and the merged harness ends the attempt on it), so
// the status reaches Idle by a user cancel of Processing instead (golden 2e):
// the cancel resets the UI and leaves the owner `Stopping`, which is the
// barrier. The sealed stop's `clear_owner` has not run when the start looks at
// the owner (`is_dictation_cleanup_pending`), so the start is refused by R101.12
// and leaves the status `Idle`.

fn pd06b_pipeline_guard_rewrites_idle_while_the_owner_is_stopping(world: &Arc<World>) {
    let mut stop = processing_with_the_pipeline_running(world);
    cancelled(world, "cancel");
    assert_eq!(status(world), DictationStatus::Idle);
    let trace = world.trace();
    assert_eq!(
        count(&trace, "supervisor.notify 1 Idle"),
        0,
        "no supervisor Idle: production cannot send one for a sealed stop"
    );
    assert_eq!(
        count(&trace, "supervisor.clear_owner 1"),
        0,
        "the sealed stop's owner clear has not run"
    );
    world.note("the sealed stop's owner is still Stopping: a start is refused by R101.12");
    assert_eq!(start_reply(world), audio_recovering("recovering"));
    assert_eq!(
        status(world),
        DictationStatus::Idle,
        "the refusal writes no status (PD-18 / PD-19 fix)"
    );
    assert_eq!(
        count(
            &world.trace(),
            "supervisor.is_dictation_cleanup_pending 1 -> true"
        ),
        1,
        "the start was refused because cleanup was pending"
    );
    world.open_gate("pipeline");
    let reply = complete(&mut stop);
    world.reply("stop", &reply);
    let trace = world.trace();
    assert_eq!(
        count(&trace, "supervisor.notify 1 CleanupFinished"),
        0,
        "the guard's write precedes the sealed stop's CleanupFinished"
    );
    let returned = position(&trace, "pipeline 1 returns");
    let guard = position(&trace, "pipeline 1 idle_guard wrote_idle=true");
    assert!(returned < guard, "the guard's finish follows the pipeline");
    assert!(
        !trace[returned..]
            .iter()
            .any(|line| line == "~ status Recovering -> Idle"),
        "there is no Recovering for the guard to overwrite: {trace:#?}"
    );
    assert_eq!(status(world), DictationStatus::Idle);
}

#[test]
fn pd06_pipeline_guard_rewrites_idle_while_the_owner_is_stopping() {
    repeat(&sub(
        "PD-6 (b) R204a.2",
        pd06b_pipeline_guard_rewrites_idle_while_the_owner_is_stopping,
    ));
}

// ----------------------------------------------------------------- PD-8
// C7.1 PD-8, row R103.2: a start whose supervisor cancel landed first
// (status Recovering) still installs its context in the flush branch, and
// nothing clears it until the next `CX-`.

fn pd08_flush_leaves_the_context_installed(world: &Arc<World>) {
    world.knobs().cold_start = ColdStart::ReadyAfterContext;
    world.close_gate("smart_capture");
    let mut start = world.start();
    assert!(poll_once(&mut start).is_pending());
    world.note("the start is parked in its context resolution; no context is installed");
    world.notify(
        1,
        AudioLifecycleEvent::Recovering {
            reason: AudioCancelReason::User,
        },
    );
    assert_eq!(status(world), DictationStatus::Recovering);
    assert!(world.state().app_state.active_context(1).is_none());
    world.open_gate("smart_capture");
    let reply = complete(&mut start);
    world.reply("start", &reply);
    assert_eq!(reply, audio_recovering("recovering"));
    assert!(
        world.state().app_state.active_context(1).is_some(),
        "PD-8: the flushing start left its context installed"
    );
    world.release_ready();
    assert!(world.state().app_state.active_context(1).is_some());
    assert!(world.state().app_state.clear_active_context(1));
    assert!(world.state().app_state.active_context(1).is_none());
}

#[test]
fn pd08_flushing_start_leaves_its_context_installed() {
    repeat(&sub("PD-8 R103.2", pd08_flush_leaves_the_context_installed));
}

// ----------------------------------------------------------------- PD-9
// C7.1 PD-9 (C4.6): a start future dropped between the begin-ledger
// registration and `spawn_begin` leaves a registered row nobody resolves, so a
// completion requested afterwards is held forever.

fn pd09_start_dropped_after_register(world: &Arc<World>) {
    world.close_gate("smart_capture");
    let mut start = world.start();
    assert!(poll_once(&mut start).is_pending());
    world.note("the start is parked after begin_register and the supervisor ack");
    assert!(dictation_performance_begins().begin_is_pending(1));
    drop(start);
    world.note("the start future is dropped; nothing aborts or begins the row");
    let state = world.state();
    assert!(state.app_state.recording_transition.try_lock().is_ok());
    assert_eq!(status(world), DictationStatus::Starting);
    assert!(dictation_performance_begins().begin_is_pending(1));
    complete_dictation_performance(
        &state.performance,
        1,
        RunOutcomeV1::Cancelled {
            stage: PerformanceStageV1::CaptureFinalization,
        },
        Vec::new(),
        None,
        None,
    );
    let coordinator = dictation_performance_begins();
    assert!(
        !coordinator.completion_is_claimed(1),
        "PD-9: the completion is held behind a begin that never runs"
    );
    assert!(coordinator.begin_is_pending(1));
}

#[test]
fn pd09_dropped_start_orphans_the_begin_ledger_row() {
    repeat(&sub("PD-9", pd09_start_dropped_after_register));
}

// ---------------------------------------------------------------- PD-10
// C7.1 PD-10 (C4.5 T2): `claim_terminal` is false for an id never accepted,
// and the ledger forgets ids after 128.

fn pd10a_start_refused_before_the_supervisor_accepted(world: &Arc<World>) {
    {
        let mut knobs = world.knobs();
        knobs.start_ack = Some(AudioStartError::SpawnFailed(
            "scripted start failure".to_string(),
        ));
        knobs.accept_before_failing = false;
    }
    let reply = start_reply(world);
    assert!(reply.is_err());
    let state = world.state();
    assert_eq!(
        state.app_state.dictation_telemetry.terminal_for_test(1),
        None
    );
    assert!(!world
        .trace()
        .iter()
        .any(|line| line.starts_with("~ terminal 1 ")));
    // The start's own `TERM` was dropped, and any later one is too.
    assert!(!emit_dictation_terminal(
        &state,
        1,
        DictationTerminalOutcome::CaptureInitFailure,
        DictationErrorCode::RuntimeFailure,
    ));
}

fn pd10b_ledger_forgets_ids_after_128(world: &Arc<World>) {
    for recording_id in 1..=129 {
        world.accept_silently(recording_id);
    }
    let state = world.state();
    let terminal = |recording_id| {
        emit_dictation_terminal(
            &state,
            recording_id,
            DictationTerminalOutcome::Superseded,
            DictationErrorCode::StaleOwner,
        )
    };
    assert!(!terminal(1), "id 1 was evicted by the 129th acceptance");
    assert_eq!(
        state.app_state.dictation_telemetry.terminal_for_test(1),
        None
    );
    assert!(terminal(2));
    assert!(terminal(129));
}

#[test]
fn pd10_terminal_before_accepted_is_dropped_and_ledger_evicts() {
    repeat(&sub(
        "PD-10 start refused before accepted",
        pd10a_start_refused_before_the_supervisor_accepted,
    ));
    repeat(&sub(
        "PD-10 eviction after 128",
        pd10b_ledger_forgets_ids_after_128,
    ));
}

// ---------------------------------------------------------------- PD-11
// C7.1 PD-11 (C4.5 T5): `emit_dictation_terminal_with_capture` claims the
// telemetry ledger and then calls `dictation_diagnostics.complete`, two steps
// with nothing between them. A is the caller paused between the two steps: the
// test takes only A's telemetry claim, directly. B is the production
// `emit_dictation_terminal`, so a fix that makes the function atomic (gate
// `complete` on the claim) changes B's behaviour and fails this witness.
// (Its asynchronous persist runs on the blocking pool and is not observed.)

fn pd11_claim_and_complete_are_two_steps(world: &Arc<World>) {
    let state = world.state();
    let directory = tempfile::tempdir().expect("diagnostics directory");
    state
        .dictation_diagnostics
        .initialize(directory.path().join("diagnostics"))
        .expect("diagnostics store");
    state.dictation_diagnostics.arm_next().expect("arm");
    assert!(state.dictation_diagnostics.claim(1));
    world.accept_silently(1);
    let telemetry = &state.app_state.dictation_telemetry;
    // A claims the terminal ledger first.
    assert!(telemetry.emit_terminal_with_output(
        1,
        DictationTerminalOutcome::Success,
        DictationErrorCode::None,
        0
    ));
    // A is paused here, between the function's two steps. B is the production
    // function itself: it loses the telemetry claim and still reaches
    // `complete`, which consumes the one-shot capture.
    world.note(
        "A holds the telemetry claim and has not called complete; B runs the production emitter",
    );
    assert!(
        !emit_dictation_terminal(
            &state,
            1,
            DictationTerminalOutcome::PipelineFailure,
            DictationErrorCode::TranscriptionFailed,
        ),
        "B lost the telemetry claim"
    );
    // A resumes: its `complete` finds nothing left, so A's outcome is never
    // written to diagnostics although A owns the terminal.
    assert!(
        state
            .dictation_diagnostics
            .complete(
                1,
                DictationCaptureCompletion::Terminal {
                    outcome: DictationTerminalOutcome::Success,
                    error_code: DictationErrorCode::None,
                },
            )
            .is_none(),
        "PD-11: B, which lost the claim, used up the capture"
    );
    // The ledger keeps A's outcome; diagnostics took B's.
    assert_eq!(
        telemetry.terminal_for_test(1),
        Some((DictationTerminalOutcome::Success, DictationErrorCode::None))
    );
}

#[test]
fn pd11_terminal_claim_and_diagnostics_complete_are_not_atomic() {
    repeat(&sub("PD-11", pd11_claim_and_complete_are_two_steps));
}

// ---------------------------------------------------------------- PD-13
// C7.1 PD-13, fixed (#1191). A panic in the stop task (or in the pipeline, past
// its `IdleGuard`) used to restore Idle on unwind and claim no terminal (R204a.6).
// The guard's drop now sees the unwind and finishes as `Unwound` (R204a.7): it
// claims `PipelineFailure/WorkerPanicked` in `Pre`, then writes Idle, clears the
// keyboard gate and emits `idle` under D, so the windows leave `processing` (the
// stop's 204b section, which would have emitted it, never runs).

const PANIC_TERMINAL: &str = "~ terminal 1 PipelineFailure/WorkerPanicked";

/// The unwinding guard emits `idle` exactly once after the stop's `processing`, and after
/// its own `Pre` (the terminal claim, when it wins).
fn assert_unwind_emitted_idle_once(trace: &[String]) {
    let processing = position(trace, "emit recording-status-changed \"processing\"");
    let idles: Vec<usize> = trace[processing..]
        .iter()
        .enumerate()
        .filter(|(_, line)| **line == IDLE_EMIT)
        .map(|(at, _)| processing + at)
        .collect();
    assert_eq!(idles.len(), 1, "the unwind emits idle once: {trace:#?}");
    if let Some(terminal) = trace.iter().position(|line| line == PANIC_TERMINAL) {
        assert!(
            terminal < idles[0],
            "TERM (Pre) precedes EM(idle) (In): {trace:#?}"
        );
    }
}

/// A panic in the stop command after its `IdleGuard` is armed: the unwind claims
/// the terminal, writes Idle, clears the keyboard gate and emits `idle` once.
fn pd13a_panic_in_the_stop_path(world: &Arc<World>) {
    recording(world);
    world.on("supervisor.stop", || panic!("scripted stop-task panic"));
    let mut stop = world.stop(None);
    let unwound = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let _ = poll_once(&mut stop);
    }));
    assert!(
        unwound.is_err(),
        "the scripted panic unwinds out of the stop"
    );
    drop(stop);
    world.note("the stop task panicked; its guard dropped during the unwind");
    let state = world.state();
    assert_eq!(status(world), DictationStatus::Idle);
    assert!(!keyboard::is_processing());
    let trace = world.trace();
    assert_unwind_emitted_idle_once(&trace);
    let terminals: Vec<_> = trace
        .iter()
        .filter(|line| line.starts_with("~ terminal 1 "))
        .collect();
    assert_eq!(
        terminals,
        [PANIC_TERMINAL],
        "exactly one terminal, the guard's"
    );
    assert_eq!(
        state.app_state.dictation_telemetry.terminal_for_test(1),
        Some((
            DictationTerminalOutcome::PipelineFailure,
            DictationErrorCode::WorkerPanicked
        ))
    );
    // The claim is taken: a later sink loses it.
    assert!(!emit_dictation_terminal(
        &state,
        1,
        DictationTerminalOutcome::PipelineFailure,
        DictationErrorCode::RuntimeFailure,
    ));
}

/// A panic inside the pipeline, after the real `IdleGuard` the fake pipeline
/// builds first: the guard's drop claims the terminal, writes Idle, clears the
/// gate and emits `idle` once (R204a.7).
fn pd13b_panic_in_the_pipeline(world: &Arc<World>) {
    recording(world);
    world.knobs().stop_result = Ok(16_000);
    world.on("pipeline", || panic!("scripted pipeline panic"));
    let mut stop = world.stop(None);
    let unwound = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let _ = poll_once(&mut stop);
    }));
    assert!(
        unwound.is_err(),
        "the scripted panic unwinds out of the stop"
    );
    drop(stop);
    world.note("the pipeline panicked; its IdleGuard dropped during the unwind");
    let state = world.state();
    assert_eq!(status(world), DictationStatus::Idle);
    assert!(!keyboard::is_processing());
    let trace = world.trace();
    assert_unwind_emitted_idle_once(&trace);
    let terminals: Vec<_> = trace
        .iter()
        .filter(|line| line.starts_with("~ terminal 1 "))
        .collect();
    assert_eq!(
        terminals,
        [PANIC_TERMINAL],
        "exactly one terminal, the guard's"
    );
    assert!(!emit_dictation_terminal(
        &state,
        1,
        DictationTerminalOutcome::PipelineFailure,
        DictationErrorCode::RuntimeFailure,
    ));
}

/// The unwinding guard's claim is first-wins: when the recording's terminal was claimed
/// before the panic, the guard's `TERM` loses, and its `Pre` still goes on to `CX-` and its
/// D section still writes Idle, clears the keyboard gate and emits `idle`.
fn pd13c_panic_after_the_terminal_was_claimed(world: &Arc<World>) {
    recording(world);
    let state = world.state();
    assert!(emit_dictation_terminal(
        &state,
        1,
        DictationTerminalOutcome::StopFailure,
        DictationErrorCode::StopFinalizationFailed,
    ));
    world.on("supervisor.stop", || panic!("scripted stop-task panic"));
    let mut stop = world.stop(None);
    let unwound = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let _ = poll_once(&mut stop);
    }));
    assert!(
        unwound.is_err(),
        "the scripted panic unwinds out of the stop"
    );
    drop(stop);
    assert_eq!(status(world), DictationStatus::Idle);
    assert!(!keyboard::is_processing());
    assert_unwind_emitted_idle_once(&world.trace());
    assert_eq!(
        state.app_state.dictation_telemetry.terminal_for_test(1),
        Some((
            DictationTerminalOutcome::StopFailure,
            DictationErrorCode::StopFinalizationFailed
        )),
        "the earlier terminal keeps winning"
    );
    assert!(
        !world.trace().iter().any(|line| line == PANIC_TERMINAL),
        "the guard's claim lost, so no WorkerPanicked terminal is recorded"
    );
}

#[test]
fn pd13_fixed_a_task_panic_claims_a_worker_panicked_terminal() {
    repeat(&sub("PD-13 stop task panic", pd13a_panic_in_the_stop_path));
    repeat(&sub("PD-13 pipeline panic", pd13b_panic_in_the_pipeline));
    repeat(&sub(
        "PD-13 panic after the terminal was claimed",
        pd13c_panic_after_the_terminal_was_claimed,
    ));
}

/// The PD-13 fix, pinned against the PD-22 fix (D-PD-2 amendment 1, issue #1191): a stop task
/// panics after its `IdleGuard` is armed, so the guard's unwind claims
/// `PipelineFailure/WorkerPanicked` (R204a.7, as in [`pd13a_panic_in_the_stop_path`]). The
/// stop's receiver is gone with the task, so the worker exit's `response.send` fails and the
/// supervisor notifies `Idle` (`audio_lifecycle.rs:2358-2373`, the undelivered-stop
/// notification, the same sender and state as the PD-22 fixtures). R211.2 claims no terminal
/// there, so before #1191 the recording ended with none. It now ends with the guard's, once.
fn pd13_fixed_a_panicked_stop_then_the_supervisors_idle(world: &Arc<World>) {
    recording(world);
    world.on("supervisor.stop", || panic!("scripted stop-task panic"));
    let mut stop = world.stop(None);
    let unwound = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let _ = poll_once(&mut stop);
    }));
    assert!(
        unwound.is_err(),
        "the scripted panic unwinds out of the stop"
    );
    drop(stop);
    world.note("the stop task panicked; its guard dropped during the unwind");
    assert_eq!(status(world), DictationStatus::Idle);
    world.notify(1, AudioLifecycleEvent::Idle);
    assert_eq!(status(world), DictationStatus::Idle);
    let state = world.state();
    let trace = world.trace();
    let terminals: Vec<_> = trace
        .iter()
        .filter(|line| line.starts_with("~ terminal 1 "))
        .collect();
    assert_eq!(
        terminals,
        [PANIC_TERMINAL],
        "the guard's terminal, once; the supervisor's Idle claims none"
    );
    assert_eq!(
        state.app_state.dictation_telemetry.terminal_for_test(1),
        Some((
            DictationTerminalOutcome::PipelineFailure,
            DictationErrorCode::WorkerPanicked
        ))
    );
}

#[test]
fn pd13_fixed_a_panicked_stop_then_the_supervisors_idle_keeps_the_guards_terminal() {
    repeat(&sub(
        "PD-13 fixed (#1191): a panicked stop, then the supervisor's Idle (R211.2)",
        pd13_fixed_a_panicked_stop_then_the_supervisors_idle,
    ));
}

// ---------------------------------------------------------------- PD-14
// C7.1 PD-14: `hide_on_ticker_exit` runs after the ticker loop, so a panic in
// the loop never hides the preview pill. The ticker task needs a concrete
// `AppHandle<Wry>`, which no port reaches, so this witnesses the loop through
// the behaviour-neutral `run_partial_ticker_loop` seam (Stage 1, called out in
// the PR). Time is tokio's paused clock: nothing waits on a real timer.

fn paused_runtime() -> tokio::runtime::Runtime {
    tokio::runtime::Builder::new_current_thread()
        .enable_time()
        .start_paused(true)
        .build()
        .expect("paused-time runtime")
}

#[test]
fn pd14_ticker_task_panic_never_runs_the_hide() {
    use std::cell::Cell;
    for _ in 0..repeat_count() {
        // Control: a loop that ends by itself hides exactly once.
        let (ticks, exits) = (Cell::new(0), Cell::new(0));
        let polls = Cell::new(0);
        paused_runtime().block_on(run_partial_ticker_loop(
            std::time::Duration::from_millis(700),
            || {
                polls.set(polls.get() + 1);
                polls.get() < 3
            },
            || ticks.set(ticks.get() + 1),
            || exits.set(exits.get() + 1),
        ));
        assert_eq!((ticks.get(), exits.get()), (2, 1));

        // PD-14: a panic inside the loop skips the hide.
        let exits = Cell::new(0);
        let unwound = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            paused_runtime().block_on(run_partial_ticker_loop(
                std::time::Duration::from_millis(700),
                || true,
                || panic!("scripted ticker panic"),
                || exits.set(exits.get() + 1),
            ));
        }));
        assert!(unwound.is_err());
        assert_eq!(exits.get(), 0, "PD-14: no hide after a ticker panic");
    }
}

// ------------------------------------------------- the retiring capture (PD-18, fixed)
// PD-18 (b) and (c), and (a) in golden 4d: a start that takes R101.12 in the gap between the
// attempt's last notification and `clear_owner` (audio_lifecycle.rs:2460) used to write
// `Idle -> Recovering` and leave nothing to restore Idle. R101.12 is a pure refusal now: the
// start is answered `audio_recovering`, the status stays `Idle` and nothing is published. The
// fake supervisor can hold the gap open, so (b) and (c) are witnessed here as well as by the
// property harness.

/// After the owner is cleared the app is `Idle` and usable: the stop and the cancel find
/// nothing to act on, and a start is accepted with the next id.
fn pd18_the_app_is_idle_and_usable(world: &Arc<World>, held_at: &str) {
    assert_eq!(status(world), DictationStatus::Idle);
    assert_eq!(
        world.state().app_state.recording_id.load(Ordering::SeqCst),
        1
    );
    assert_eq!(
        stop_reply(world, None),
        Ok(serde_json::json!({ "type": "not_recording", "state": "idle" }))
    );
    cancelled(world, "cancel");
    assert_eq!(status(world), DictationStatus::Idle);
    assert_eq!(
        start_reply(world),
        Ok(serde_json::json!({
            "recordingId": 2,
            "state": "starting",
            "type": "recording_starting"
        })),
        "the start after the owner clears is accepted"
    );
    assert_eq!(status(world), DictationStatus::Recording);
    let trace = world.trace();
    let held = position(&trace, held_at);
    assert!(
        !trace[held..]
            .iter()
            .any(|line| line.starts_with("supervisor.notify 1 ")),
        "no notification follows the gap: {trace:#?}"
    );
}

/// The refused start wrote nothing: no `Idle -> Recovering`, no `recovering` emit after the
/// cleanup-pending read.
fn pd18_the_refusal_wrote_nothing(world: &Arc<World>) {
    let trace = world.trace();
    let pending = position(&trace, "supervisor.is_dictation_cleanup_pending 1 -> true");
    assert!(
        !trace[pending..].iter().any(|line| {
            line.starts_with("~ status Idle -> Recovering")
                || line == "emit recording-status-changed \"recovering\""
        }),
        "a refused start writes and publishes nothing: {trace:#?}"
    );
}

/// (b) Idle-arm tail: `Idle` is notified while the public phase is `Stopping`
/// (an undelivered, timed-out stop); the supervisor then reaches its gap.
fn pd18b_start_in_the_idle_arm_tail(world: &Arc<World>) {
    recording(world);
    world.knobs().stop_result = Err("stop timed out");
    let idle = Arc::clone(world);
    world.on("supervisor.stop", move || {
        idle.notify(1, AudioLifecycleEvent::Idle)
    });
    let reply = stop_reply(world, None);
    assert_eq!(reply, Err("stop timed out".to_string()));
    assert_eq!(status(world), DictationStatus::Idle);
    world.hold_owner_clear(1);
    assert_eq!(start_reply(world), audio_recovering("recovering"));
    assert_eq!(status(world), DictationStatus::Idle);
    pd18_the_refusal_wrote_nothing(world);
    world.release_owner_clear();
    pd18_the_app_is_idle_and_usable(world, "supervisor.hold_before_owner_clear 1");
}

/// (c) Unsealed delivered stop: the stop reply is delivered without a sealed
/// `CleanupFinished`, the short-audio path writes Idle, and the supervisor has
/// not cleared the owner.
fn pd18c_start_after_an_unsealed_delivered_stop(world: &Arc<World>) {
    recording(world);
    {
        let mut knobs = world.knobs();
        knobs.stop_result = Ok(0);
        knobs.stop_unsealed = true;
    }
    assert_eq!(
        stop_reply(world, None),
        Ok(serde_json::json!({ "state": "idle", "text": "", "type": "transcription" }))
    );
    assert_eq!(status(world), DictationStatus::Idle);
    assert_eq!(start_reply(world), audio_recovering("recovering"));
    assert_eq!(status(world), DictationStatus::Idle);
    pd18_the_refusal_wrote_nothing(world);
    world.release_owner_clear();
    pd18_the_app_is_idle_and_usable(world, "supervisor.hold_before_owner_clear 1");
}

/// Control: a sealed stop. A start taken while the sealed stop's owner is still `Stopping`
/// also reads cleanup pending and is refused with the status left `Idle`; the supervisor's
/// `CleanupFinished` after `clear_owner` then finds `Idle` (R210.2) and the app is usable.
fn pd18c_control_sealed_stop_leaves_idle(world: &Arc<World>) {
    recording(world);
    world.knobs().stop_result = Ok(0);
    assert!(stop_reply(world, None).is_ok());
    assert_eq!(start_reply(world), audio_recovering("recovering"));
    assert_eq!(status(world), DictationStatus::Idle);
    pd18_the_refusal_wrote_nothing(world);
    world.note("the supervisor finishes the sealed stop: clear_owner, then CleanupFinished");
    world.finish_sealed_stop(1);
    assert_eq!(status(world), DictationStatus::Idle);
}

#[test]
fn a_start_in_the_teardown_tail_is_refused_and_the_app_stays_idle() {
    repeat(&sub(
        "retiring capture control: sealed stop",
        pd18c_control_sealed_stop_leaves_idle,
    ));
    repeat(&sub(
        "retiring capture (b) Idle-arm tail",
        pd18b_start_in_the_idle_arm_tail,
    ));
    repeat(&sub(
        "retiring capture (c) unsealed delivered stop",
        pd18c_start_after_an_unsealed_delivered_stop,
    ));
}

// ----------------------------------------------------------------- map

/// `recording_pd_witness_map.md` lists every PD, names a witness for each, and
/// every named test or golden exists.
#[test]
fn pd_witness_map_is_complete_and_names_real_tests() {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/commands");
    let map = std::fs::read_to_string(root.join("recording_pd_witness_map.md")).expect("map");
    let sources: String = [
        "recording_pd_witness_tests.rs",
        "recording_contract_tests.rs",
        "recording_golden_tests.rs",
    ]
    .iter()
    .map(|file| std::fs::read_to_string(root.join(file)).expect("test source"))
    .collect();
    let rows: Vec<&str> = map
        .lines()
        .filter(|line| line.starts_with("| PD-"))
        .collect();
    let mut seen = std::collections::BTreeSet::new();
    for row in &rows {
        let cells: Vec<&str> = row.split('|').map(str::trim).collect();
        let id = cells[1].to_string();
        seen.insert(id.clone());
        let witness = cells[3];
        assert!(
            witness == "latent" || witness.contains('`'),
            "{id}: no witness named"
        );
        for name in witness.split('`').skip(1).step_by(2) {
            let exists = if let Some(file) = name.strip_suffix(".golden") {
                root.join("recording_golden")
                    .join(format!("{file}.golden"))
                    .exists()
            } else {
                sources.contains(&format!("fn {name}("))
            };
            assert!(exists, "{id}: witness `{name}` does not exist");
        }
    }
    for number in 1..=17 {
        assert!(
            seen.contains(&format!("PD-{number}")),
            "PD-{number} missing"
        );
    }
    // PD-18 and PD-19 are fixed: their rows are gone from the map (C7.0).
    assert!(
        !seen
            .iter()
            .any(|id| id.starts_with("PD-18") || id.starts_with("PD-19")),
        "PD-18 / PD-19 were fixed and have no row in the map"
    );
}

/// The names of the functions of `source` that Cargo runs: a `#[test]` function without
/// `#[ignore]`, at any module depth. A function without the attribute, or an ignored one,
/// is not a witness.
fn running_tests(source: &str) -> std::collections::BTreeSet<String> {
    fn walk(items: &[syn::Item], names: &mut std::collections::BTreeSet<String>) {
        for item in items {
            match item {
                syn::Item::Fn(function) => {
                    let has =
                        |name: &str| function.attrs.iter().any(|attr| attr.path().is_ident(name));
                    if has("test") && !has("ignore") {
                        names.insert(function.sig.ident.to_string());
                    }
                }
                syn::Item::Mod(module) => {
                    if let Some((_, inner)) = &module.content {
                        walk(inner, names);
                    }
                }
                _ => {}
            }
        }
    }
    let file = syn::parse_file(source).expect("the findings tests parse");
    let mut names = std::collections::BTreeSet::new();
    walk(&file.items, &mut names);
    names
}

/// The names between backticks in `text` that are shell witnesses of a property-harness
/// finding (`pd<number>_...`).
fn finding_witness_names(text: &str) -> std::collections::BTreeSet<String> {
    text.split('`')
        .skip(1)
        .step_by(2)
        .filter(|name| {
            name.strip_prefix("pd").is_some_and(|rest| {
                let digits = rest.chars().take_while(char::is_ascii_digit).count();
                digits > 0 && rest[digits..].starts_with('_')
            }) && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
        })
        .map(str::to_string)
        .collect()
}

/// The section of the map that lists the defects the property harness found.
fn harness_section(map: &str) -> &str {
    let start = map
        .find("## Defects found by the property harness")
        .expect("the map has the property-harness section");
    let rest = &map[start..];
    let end = rest[3..].find("\n## ").map_or(rest.len(), |at| at + 3);
    &rest[..end]
}

/// Every `pd*_` witness the map's property-harness section names exists in
/// `recording_harness_findings_tests.rs` as a `#[test]` function without `#[ignore]`, and PD-22 and PD-23 each name at least one (PD-18, PD-19, PD-20, PD-21, PD-24 and PD-25 are fixed): renaming
/// or deleting such a test fails here instead of passing silently.
#[test]
fn the_property_harness_section_names_real_shell_tests() {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/commands");
    let map = std::fs::read_to_string(root.join("recording_pd_witness_map.md")).expect("map");
    let section = harness_section(&map);
    let names = finding_witness_names(section);
    let mut running = std::collections::BTreeSet::new();
    let source = std::fs::read_to_string(root.join("recording_harness_findings_tests.rs"))
        .expect("a findings test file");
    running.extend(running_tests(&source));
    assert!(!names.is_empty(), "the section names no shell witness");
    for name in &names {
        assert!(
            running.contains(name),
            "the map names `{name}`, which is not a `#[test]` function without `#[ignore]` in recording_harness_findings_tests.rs"
        );
    }
    // PD-18, PD-19, PD-20, PD-21 and PD-24 are fixed (see the map's "Fixed" section): no entry in this section.
    for pd in [22, 23] {
        let line = section
            .lines()
            .find(|line| line.starts_with(&format!("- **PD-{pd}**")))
            .unwrap_or_else(|| panic!("PD-{pd} has no entry in the property-harness section"));
        assert!(
            !finding_witness_names(line).is_empty(),
            "PD-{pd} names no shell witness: {line}"
        );
    }
}

/// A function without `#[test]`, an ignored test and a test in a nested module: only
/// the tests Cargo runs count as witnesses.
#[test]
fn the_witness_check_ignores_functions_cargo_never_runs() {
    let running = running_tests(
        "fn pd1_plain() {}\n#[test]\nfn pd2_runs() {}\n#[test]\n#[ignore = \"slow\"]\nfn pd3_ignored() {}\nmod inner { #[test] fn pd4_nested() {} }",
    );
    assert_eq!(
        running.into_iter().collect::<Vec<_>>(),
        vec!["pd2_runs".to_string(), "pd4_nested".to_string()]
    );
}

/// Every `shell_test` of the core crate's `FINDING_SEEDS` names a real test of
/// `recording_harness_findings_tests.rs` that the map's property-harness section names too
/// (the crate cannot see the app's tests, so the app reads the crate's source).
#[test]
fn every_finding_seed_names_a_real_shell_test() {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
    let seeds = std::fs::read_to_string(root.join("crates/dictation-core/src/property/tests.rs"))
        .expect("the property tests");
    let findings =
        std::fs::read_to_string(root.join("src/commands/recording_harness_findings_tests.rs"))
            .expect("the findings tests");
    let map = std::fs::read_to_string(root.join("src/commands/recording_pd_witness_map.md"))
        .expect("map");
    let mapped = finding_witness_names(harness_section(&map));
    let running = running_tests(&findings);
    let table = &seeds[seeds
        .find("const FINDING_SEEDS")
        .expect("FINDING_SEEDS exists")..];
    let table = &table[..table.find("\n];").expect("the table ends")];
    let mut named = 0;
    let mut rest = table;
    while let Some(at) = rest.find("shell_test:") {
        rest = &rest[at + "shell_test:".len()..];
        let entry = &rest[..rest.find("sig:").unwrap_or(rest.len())];
        if entry.trim_start().starts_with("None") {
            continue;
        }
        let name = entry
            .split('"')
            .nth(1)
            .unwrap_or_else(|| panic!("a shell_test names no string literal: {entry}"));
        named += 1;
        assert!(
            running.contains(name),
            "FINDING_SEEDS names `{name}`, which is not a `#[test]` function without `#[ignore]` in recording_harness_findings_tests.rs"
        );
        assert!(
            mapped.contains(name),
            "FINDING_SEEDS names `{name}`, which the map's property-harness section does not"
        );
    }
    // The floor is the table's own count of witnesses that name a shell test, so a fix PR
    // that removes a witness lowers it with the list, and a parser that skips an entry fails.
    // The table may be empty (every witness fixed): then both counts are zero.
    let expected = table.matches("shell_test: Some(").count();
    assert_eq!(
        named, expected,
        "read {named} shell tests from FINDING_SEEDS, which lists {expected}"
    );
}

/// Every C4.9 contract test (appendix C4.9, including the v5.1 additions).
const C4_9_TESTS: [&str; 26] = [
    "executor_phase_order",
    "executor_never_locks",
    "reentrancy_refused",
    "continuation_unknown_forged_kind_takes_site_rule",
    "continuation_stale_uses_site_rule",
    "terminal_first_wins_under_concurrency",
    "terminal_dropped_before_accepted",
    "start_timeout_races_supervisor_cancel",
    "init_failed_terminal_precedes_start_err",
    "perf_ledger_table",
    "cancel_window_preserved",
    "panic_partial_application",
    "take_attempts_iff_recovering",
    "panic_before_st_leaves_core_equal_live",
    "reentrancy_refused_before_lock",
    "awaited_effect_is_last_in_phase",
    "awaited_effect_resumes_as_continuation",
    "history_lock_is_leaf",
    "unknown_op_runs_site_stale_rule",
    "outstanding_op_never_evicted",
    "owner_drop_retires_op",
    "emit_result_gates_pres",
    "wrong_kind_token_does_not_retire_legit_op",
    "ret_if_matches_is_one_lock",
    "persisted_core_has_only_m1_m2",
    "m3_m4_observed_before_and_after_cutover",
];

/// Decision D-S1-1: every C4.9 test is implemented here (a test function of
/// that name exists in `recording_contract_tests.rs`) or is listed in the map's
/// owner table with the Stage 2 PR that cannot merge without it and the reason
/// it cannot exist yet. `take_attempts_iff_recovering` was split (stop half, then
/// start half in Stage 2a-4) and is now implemented in full.
///
/// The gate is also **enforced from the code side** (decision D-S1-5 b): each
/// OWNED test has marker symbols of its subject, `(path under src/, text)`. If
/// a marker exists while the row is still OWNED, the subject has landed and the
/// owner PR is shipping without its test, so the test fails. Moving a row out of
/// OWNED means implementing the tests in `recording_contract_tests.rs`. A new
/// OWNED name must register its markers here.
const OWNED_SUBJECT_MARKERS: &[(&str, &[(&str, &str)])] = &[
    // No test is owed any more: the start family's smart-auto port landed in
    // Stage 2a-4 together with `take_attempts_iff_recovering` (start half).
];

#[test]
fn c4_9_every_contract_test_is_implemented_or_owned() {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/commands");
    let map = std::fs::read_to_string(root.join("recording_pd_witness_map.md")).expect("map");
    let contract =
        std::fs::read_to_string(root.join("recording_contract_tests.rs")).expect("contract tests");
    let mut owned = std::collections::BTreeMap::new();
    for row in map.lines().filter(|line| line.starts_with("| OWNED ")) {
        let cells: Vec<&str> = row.split('|').map(str::trim).collect();
        let (names, owner, reason) = (cells[2], cells[3], cells[4]);
        assert!(
            owner.starts_with("2a") && !reason.is_empty(),
            "an owned test needs a 2a owner PR and a reason: {row}"
        );
        for name in names.split('`').skip(1).step_by(2) {
            assert!(
                C4_9_TESTS.contains(&name),
                "`{name}` is not a C4.9 test name"
            );
            assert!(
                owned.insert(name.to_string(), owner.to_string()).is_none(),
                "`{name}` is owned twice"
            );
        }
    }
    let src = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    for name in owned.keys() {
        let markers = OWNED_SUBJECT_MARKERS
            .iter()
            .find(|(owned_name, _)| owned_name == name)
            .unwrap_or_else(|| panic!("OWNED `{name}` has no entry in OWNED_SUBJECT_MARKERS"))
            .1;
        for (path, symbol) in markers {
            let landed = std::fs::read_to_string(src.join(path))
                .map(|text| text.contains(symbol))
                .unwrap_or(false);
            assert!(
                !landed,
                "`{symbol}` exists in src/{path}, so the subject of OWNED `{name}` has landed: \
                 implement the test in recording_contract_tests.rs and drop its OWNED row"
            );
        }
    }
    for name in C4_9_TESTS {
        let implemented = contract.contains(&format!("fn {name}("));
        let owner = owned.get(name);
        assert!(
            implemented || owner.is_some(),
            "C4.9 `{name}` is neither implemented nor owned by a Stage 2 PR"
        );
        if implemented && owner.is_some() {
            assert_eq!(
                name, "take_attempts_iff_recovering",
                "`{name}` is implemented, so its owner row is stale"
            );
        }
    }
}
