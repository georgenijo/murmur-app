//! `spawn_vad_stream` picks the scorer from the recording's frozen settings.
#![cfg(test)]

use super::tests::test_state;
use super::*;

struct Fixture {
    app: tauri::App<tauri::test::MockRuntime>,
    /// Files are written and removed through this path only. `vad_model_path()` is
    /// the real installed model whenever another test has just cleared the seam.
    dir: tempfile::TempDir,
    _model: crate::vad::test_seam::Installed,
    _store: crate::vad_stream::StoreOverride,
    /// Dropped last: the ready-handoff cases use the same process-wide seams.
    _seams: std::sync::MutexGuard<'static, ()>,
}

impl Fixture {
    /// The regular VAD model exists; the streaming ONNX model does not.
    fn new() -> Self {
        let seams = golden_harness::GOLDEN_LOCK.lock_or_recover();
        let dir = tempfile::tempdir().unwrap();
        let model = crate::vad::test_seam::install(dir.path());
        let store = crate::vad_stream::StoreOverride::set(dir.path());
        std::fs::write(dir.path().join(crate::vad::VAD_MODEL_FILENAME), b"vad").unwrap();
        let app = tauri::test::mock_builder()
            .manage(test_state(AppState::default()))
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .expect("build mock Tauri app");
        Self {
            app,
            dir,
            _model: model,
            _store: store,
            _seams: seams,
        }
    }

    /// Start recording `id`; returns whether its VAD stream is alive and how many
    /// times the streaming (ONNX) start was entered.
    fn record(&self, id: u64, streaming: bool, incremental: bool, vad: u32) -> (bool, usize) {
        let state = self.app.state::<State>();
        let app_state = &state.app_state;
        app_state.recording_id.store(id, Ordering::SeqCst);
        {
            let mut dictation = app_state.dictation.lock_or_recover();
            dictation.status = DictationStatus::Recording;
            dictation.streaming_pipeline_enabled = streaming;
            dictation.incremental_vad_enabled = incremental;
            dictation.vad_sensitivity = vad;
        }
        let destination = select_recording_destination(
            &crate::frontmost::DeliveryTargetSnapshot::Incomplete,
            crate::smart_destination::Snapshot::Disabled,
        );
        app_state.set_active_context(id, resolve_recording_context(app_state, destination));
        let before = crate::vad_stream::test_starts::count(id);
        spawn_vad_stream(self.app.handle().clone(), id);
        (
            app_state.vad_stream.consumed(id).is_some(),
            crate::vad_stream::test_starts::count(id) - before,
        )
    }
}

#[test]
fn only_the_incremental_setting_streams_with_the_regular_model() {
    let fixture = Fixture::new();
    assert_eq!(fixture.record(1, false, false, 50), (false, 0), "both off");
    assert_eq!(fixture.record(2, false, true, 50), (true, 0), "incremental");
    assert_eq!(fixture.record(3, false, true, 0), (false, 0), "VAD off");
    assert_eq!(
        fixture.record(4, true, true, 50),
        (false, 1),
        "streaming wins"
    );
    std::fs::remove_file(fixture.dir.path().join(crate::vad::VAD_MODEL_FILENAME)).unwrap();
    assert_eq!(fixture.record(5, false, true, 50), (false, 0), "no model");
}

#[test]
fn cancelling_drops_the_stream_and_the_next_recording_starts_fresh() {
    let fixture = Fixture::new();
    assert_eq!(fixture.record(1, false, true, 50), (true, 0));
    let state = fixture.app.state::<State>();
    let slot = &state.app_state.vad_stream;
    assert!(slot.push(1, 0, &[0.0; 100]));
    state.app_state.cancel_recording(1);
    assert!(state.app_state.clear_active_context(1));
    assert_eq!(slot.consumed(1), None);
    assert_eq!(fixture.record(2, false, true, 50), (true, 0));
    assert!(
        !slot.push(1, 100, &[0.0; 100]),
        "the old worker is locked out"
    );
    assert_eq!(slot.consumed(2), Some(0));
}
