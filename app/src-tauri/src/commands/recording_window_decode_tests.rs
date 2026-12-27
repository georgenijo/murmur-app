//! Decoding ahead while speaking, through the functions the preview
//! tick and the stop path call.
#![cfg(test)]

use super::tests::test_state;
use super::*;
use crate::audio_lifecycle::PeekSince;
#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
use crate::transcriber::COREML_ULTRA_MODEL_NAME;
use crate::transcriber::{TranscriptionBackend, COREML_MODEL_NAME};
#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
use crate::vad_stream::SegmentParams;
use crate::vad_stream::StreamSnapshot;
use crate::window_decode::{Reason, WindowDecode};
use std::path::PathBuf;

#[derive(Debug, PartialEq)]
enum Call {
    Whole(usize),
    Ahead(usize),
}

/// Answers from a script and records what it was asked to decode.
#[derive(Default)]
struct Scripted {
    whole: Vec<&'static str>,
    ahead: Option<(&'static str, usize)>,
    vocabulary: Vec<String>,
    calls: Vec<Call>,
}

impl TranscriptionBackend for Scripted {
    fn name(&self) -> &str {
        "scripted"
    }
    fn load_model(&mut self, _: &str) -> Result<(), String> {
        Ok(())
    }
    fn is_model_loaded(&self, _: &str) -> bool {
        true
    }
    fn transcribe(
        &mut self,
        samples: &[f32],
        _: &str,
        _: Option<&str>,
        _: bool,
    ) -> Result<String, String> {
        self.calls.push(Call::Whole(samples.len()));
        Ok(self.whole.remove(0).to_string())
    }
    fn set_vocabulary(&mut self, terms: &[String]) {
        self.vocabulary = terms.to_vec();
    }
    fn transcribe_decoded_ahead(
        &mut self,
        samples: &[f32],
        _: bool,
    ) -> Result<(String, usize), String> {
        self.calls.push(Call::Ahead(samples.len()));
        self.ahead
            .map(|(text, windows)| (text.to_string(), windows))
            .ok_or("failed".into())
    }
    fn token_count(&self, _: &str) -> Option<usize> {
        None
    }
    fn model_exists(&self) -> bool {
        true
    }
    fn models_dir(&self) -> Result<PathBuf, String> {
        Ok(std::env::temp_dir())
    }
    fn reset(&mut self) {}
}

fn settings(enabled: bool) -> dictation_context::TranscriptionSettings {
    dictation_context::TranscriptionSettings {
        model_name: COREML_MODEL_NAME.into(),
        language: "auto".into(),
        vad_sensitivity: 50,
        prompt: None,
        vocabulary: Vec::new(),
        smart_punctuation: true,
        streaming_pipeline_enabled: false,
        incremental_vad_enabled: enabled,
        decode_during_speech_enabled: enabled,
    }
}

fn final_text(
    backend: &mut Scripted,
    windows: Option<Result<(), Reason>>,
) -> BackendTranscriptionAttempt {
    let mut settings = settings(windows.is_some());
    settings.vocabulary = vec!["Tauri".into()];
    let (kept, original) = (vec![0.1; 300_000], vec![0.1; 400_000]);
    decode_final_with_windows(
        backend,
        &settings,
        1,
        &kept,
        &original,
        true,
        windows,
        Ok(None),
    )
    .inspect(|_| assert_eq!(backend.vocabulary, ["Tauri"]))
    .unwrap()
    .attempt
}

#[test]
fn stop_uses_the_windows_or_falls_back_to_the_whole_clip() {
    // Setting off: exactly today's single whole-clip decode.
    let mut backend = Scripted {
        whole: vec!["whole"],
        ..Default::default()
    };
    assert_eq!(final_text(&mut backend, None).text, "whole");
    assert_eq!(backend.calls, [Call::Whole(300_000)]);

    let mut backend = Scripted {
        ahead: Some(("joined", 1)),
        ..Default::default()
    };
    assert_eq!(final_text(&mut backend, Some(Ok(()))).text, "joined");
    assert_eq!(backend.calls, [Call::Ahead(300_000)]);

    // Unusable windows, or a failure decoding the remaining ones.
    let mut backend = Scripted {
        whole: vec!["whole", "whole"],
        ..Default::default()
    };
    let mismatch = Some(Err(Reason::BufferReset));
    assert_eq!(final_text(&mut backend, mismatch).text, "whole");
    assert_eq!(final_text(&mut backend, Some(Ok(()))).text, "whole");
    assert_eq!(backend.calls.len(), 3);
    assert_eq!(backend.calls[2], Call::Whole(300_000));
}

#[test]
fn an_empty_result_from_the_windows_retries_the_original_clip() {
    for (retried, error) in [
        ("found", None),
        ("", Some(DictationErrorCode::CoremlVadRetryExhausted)),
    ] {
        let mut backend = Scripted {
            whole: vec![retried],
            ahead: Some((" ", 1)),
            ..Default::default()
        };
        let attempt = final_text(&mut backend, Some(Ok(())));
        assert_eq!(attempt.text, retried);
        assert_eq!(attempt.empty_error, error);
        assert_eq!(backend.calls.last(), Some(&Call::Whole(400_000)));
    }
}

#[test]
fn a_tick_skips_when_audio_is_unavailable_and_a_reset_ends_the_session() {
    let raw = vec![0.5; 400_000];
    let snapshot = || {
        Some(StreamSnapshot {
            segments: vec![(0, raw.len())],
            scored_samples: raw.len(),
        })
    };
    let session = Mutex::new(WindowDecode::default());
    let unreachable = || -> Option<StreamSnapshot> { panic!("setting off must read nothing") };
    assert!(prepare_window_decode(1, &session, unreachable, |_| panic!()).is_none());

    session.lock_or_recover().begin(1);
    let active = || session.lock_or_recover().is_active(1);
    assert!(prepare_window_decode(1, &session, || None, |_| panic!()).is_none());
    assert!(prepare_window_decode(1, &session, snapshot, |_| PeekSince::NotCurrent).is_none());
    assert!(active());
    let window = prepare_window_decode(1, &session, snapshot, |from| {
        PeekSince::Samples(raw[from..].to_vec())
    });
    assert_eq!(window.unwrap().index, 0);
    session.lock_or_recover().commit(1, 0, Ok(()));
    session.lock_or_recover().begin(2);
    assert!(prepare_window_decode(2, &session, snapshot, |_| PeekSince::Reset).is_none());
    assert!(!session.lock_or_recover().is_active(2));
}

/// The setting is frozen at start, needs the Core ML model, brings the
/// incremental VAD with it, and yields to the streaming setting.
#[test]
fn the_setting_applies_only_to_core_ml_without_streaming() {
    let app = tauri::test::mock_builder()
        .manage(test_state(AppState::default()))
        .build(tauri::test::mock_context(tauri::test::noop_assets()))
        .expect("build mock Tauri app");
    let state = app.state::<State>();
    let resolve = |model: &str, streaming: bool, enabled: bool| {
        {
            let mut dictation = state.app_state.dictation.lock_or_recover();
            dictation.model_name = model.into();
            dictation.streaming_pipeline_enabled = streaming;
            dictation.incremental_vad_enabled = false;
            dictation.decode_during_speech_enabled = enabled;
        }
        let destination = select_recording_destination(
            &crate::frontmost::DeliveryTargetSnapshot::Incomplete,
            crate::smart_destination::Snapshot::Disabled,
        );
        let settings = resolve_recording_context(&state.app_state, destination)
            .transcription
            .clone();
        (
            settings.decode_during_speech_enabled,
            settings.incremental_vad_enabled,
        )
    };
    assert_eq!(resolve(COREML_MODEL_NAME, false, true), (true, true));
    assert_eq!(resolve(COREML_MODEL_NAME, false, false), (false, false));
    assert_eq!(resolve(COREML_MODEL_NAME, true, true), (false, false));
    assert_eq!(resolve("base.en", false, true), (false, false));

    // FluidAudio cannot reuse windows decoded with a vocabulary.
    state
        .app_state
        .dictation
        .lock_or_recover()
        .vocabulary_entries = vec![crate::state::VocabularyEntry {
        id: "1".into(),
        written: "Tauri".into(),
        aliases: Vec::new(),
        enabled: true,
        scope: crate::state::VocabularyScope::Global,
    }];
    assert_eq!(resolve(COREML_MODEL_NAME, false, true), (false, false));
}

/// Deterministic pseudo-random numbers (splitmix64).
#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
struct Random(u64);

#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
impl Random {
    fn below(&mut self, limit: usize) -> usize {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        ((z ^ (z >> 31)) % limit as u64) as usize
    }
}

/// Stop: skip what was decoded ahead, or decode the whole clip. Returns the text
/// and the number of windows skipped.
#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
fn stop(
    backend: &mut dyn TranscriptionBackend,
    ahead: Result<(), Reason>,
    kept: &[f32],
    raw: &[f32],
) -> (String, Result<usize, Reason>) {
    if let Err(reason) = ahead {
        return (whole(backend, kept, raw), Err(reason));
    }
    let (text, windows) = backend.transcribe_decoded_ahead(kept, true).unwrap();
    let text = match text.trim() {
        "" => whole(backend, kept, raw),
        _ => text,
    };
    (text, Ok(windows))
}

/// Today's decode of the kept speech, with the retry of the original clip.
#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
fn whole(backend: &mut dyn TranscriptionBackend, kept: &[f32], raw: &[f32]) -> String {
    let trimmed = kept.len() != raw.len();
    let model = COREML_MODEL_NAME;
    transcribe_with_coreml_vad_retry_report(backend, model, kept, raw, trimmed, "auto", None, true)
        .unwrap()
        .text
}

/// One recording replayed through the production functions, without a microphone.
#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
struct Replay<'a> {
    vad_model: &'a std::path::Path,
    raw: &'a [f32],
}

#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
impl Replay<'_> {
    const POLL: usize = 3_200;

    /// Poll the VAD every 200 ms of audio and offer a window every `tick`
    /// samples, each followed by a display decode if `preview`, then stop.
    /// Returns the text, the kept length and the outcome.
    fn run(
        &self,
        backend: &mut dyn TranscriptionBackend,
        tick: usize,
        preview: bool,
    ) -> (String, usize, Result<usize, Reason>) {
        let params = SegmentParams::murmur(crate::vad::threshold_for_sensitivity(50));
        let path = self.vad_model.to_str().unwrap();
        let slot = crate::vad_stream::StreamSlot::default();
        let session = Mutex::new(WindowDecode::default());
        assert!(slot.begin_with(
            1,
            crate::silero_ggml::GgmlScorer::new(self.vad_model.to_path_buf())
        ));
        session.lock_or_recover().begin(1);
        // The last poll before Stop leaves up to 200 ms.
        let polled = self.raw.len().saturating_sub(Self::POLL / 2);
        let mut at = 0;
        let mut next_tick = tick;
        while at < polled {
            let end = (at + Self::POLL).min(polled);
            assert!(slot.push(1, at, &self.raw[at..end]));
            at = end;
            if at >= next_tick {
                next_tick += tick;
                let ready = prepare_window_decode(
                    1,
                    &session,
                    || slot.snapshot(1, params),
                    |from| PeekSince::Samples(self.raw[from..at].to_vec()),
                );
                if let Some(ready) = ready {
                    let decoded = backend.decode_ahead(&ready.samples, ready.index == 0);
                    session.lock_or_recover().commit(1, ready.index, decoded);
                }
                if preview {
                    let shown = &self.raw[at.saturating_sub(PARTIAL_WINDOW_SAMPLES)..at];
                    let pass = transcriber::PreviewPass::SyntheticDiagnostic;
                    let _ = backend.transcribe_preview(shown, "auto", None, true, pass);
                }
            }
        }
        let batch = || crate::vad::filter_speech(path, self.raw, params.threshold);
        let stopped = crate::vad_stream::stop_vad(true, slot.take(1), 1, self.raw, params, batch);
        let crate::vad::VadResult::Speech(kept) = stopped.0.unwrap() else {
            return (String::new(), 0, Err(Reason::NoWindows));
        };
        let ahead = session.lock_or_recover().take_final(1);
        let (text, outcome) = stop(backend, ahead, &kept, self.raw);
        (text, kept.len(), outcome)
    }

    /// Today's Stop: the batch VAD, then the whole-clip decode.
    fn today(&self, backend: &mut dyn TranscriptionBackend) -> String {
        let threshold = crate::vad::threshold_for_sensitivity(50);
        let path = self.vad_model.to_str().unwrap();
        match crate::vad::filter_speech(path, self.raw, threshold).unwrap() {
            crate::vad::VadResult::NoSpeech => String::new(),
            crate::vad::VadResult::Speech(kept) => whole(backend, &kept, self.raw),
        }
    }
}

/// Public synthetic speech in a random order and at a random phase, so windows
/// cut differently every time.
#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
struct Speech {
    clips: Vec<Vec<f32>>,
    random: Random,
}

#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
impl Speech {
    fn new(seed: u64) -> Self {
        let audio = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../bench/audio");
        let names = [
            "xxlong",
            "disfluent",
            "xlong",
            "long",
            "medium",
            "numbers",
            "jargon",
            "fast",
            "short",
        ];
        let clips = names.map(|name| {
            let wav = std::fs::read(audio.join(format!("{name}.wav"))).unwrap();
            crate::transcriber::parse_wav_to_samples(&wav).unwrap()
        });
        Self {
            clips: clips.to_vec(),
            random: Random(seed),
        }
    }

    /// `seconds` of speech with up to `pause` silent samples between clips.
    fn take(&mut self, seconds: f64, pause: usize) -> Vec<f32> {
        let samples = (seconds * 16_000.0) as usize;
        let mut out = Vec::with_capacity(samples + 1_100_000);
        while out.len() < samples {
            let clip = &self.clips[self.random.below(self.clips.len())];
            out.extend_from_slice(&clip[self.random.below(clip.len() / 2)..]);
            out.extend(std::iter::repeat_n(0.0, self.random.below(pause + 1)));
        }
        out.truncate(samples);
        out
    }
}

#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
fn real_models() -> (PathBuf, crate::transcriber::CoreMlBackend) {
    let vad_model = PathBuf::from(std::env::var_os("MURMUR_VAD_MODEL").expect("MURMUR_VAD_MODEL"));
    let mut backend = crate::transcriber::CoreMlBackend::new();
    backend.load_model(&model()).unwrap();
    (vad_model, backend)
}

#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
fn model() -> String {
    std::env::var("MURMUR_WINDOW_DECODE_MODEL").unwrap_or(COREML_ULTRA_MODEL_NAME.into())
}

#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
const TICK: usize = 11_200;

/// The real models over public synthetic speech. Prints lengths and counts only.
/// `MURMUR_VAD_MODEL=<ggml-silero-v5.1.2.bin> cargo test --release --lib
/// window_decode -- --ignored`, with the Core ML model installed. Set
/// `MURMUR_WINDOW_DECODE_HOUR=1` to add a one-hour clip and
/// `MURMUR_WINDOW_DECODE_MODEL` to use another Core ML model.
#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
#[test]
#[ignore = "needs the Core ML and ggml VAD models"]
fn real_models_give_exactly_the_text_of_the_whole_clip_decode() {
    const BEHIND: usize = 20 * 16_000;
    let mut speech = Speech::new(17);
    let mut cases: Vec<(String, Vec<f32>, usize, bool)> = Vec::new();
    for length in [
        5.0, 14.0, 14.5, 14.88, 15.0, 15.2, 15.7, 16.0, 28.0, 60.0, 180.0,
    ] {
        for (kind, pause) in [("continuous", 0), ("paused", 32_000)] {
            let raw = speech.take(length, pause);
            cases.push((format!("{kind} {length}s"), raw, TICK, false));
        }
    }
    for _ in 0..12 {
        let length = 16.0 + speech.random.below(100_000) as f64 / 1_000.0;
        let raw = speech.take(length, 20_000);
        cases.push((format!("random {length}s"), raw, TICK, false));
    }
    let minute = speech.take(60.0, 20_000);
    cases.push(("previews between, 60s".into(), minute, TICK, true));
    let long = speech.take(180.0, 0);
    cases.push(("falling behind, 180s".into(), long, BEHIND, false));
    for (kind, pause) in [("continuous", 0), ("paused", 32_000)] {
        let raw = speech.take(600.0, pause);
        cases.push((format!("{kind} 600s"), raw, TICK, false));
    }
    if std::env::var_os("MURMUR_WINDOW_DECODE_HOUR").is_some() {
        let raw = speech.take(3_600.0, 32_000);
        cases.push(("paused 3600s".into(), raw, TICK, false));
    }
    cases.push(("silence 60s".into(), vec![0.0; 960_000], TICK, false));

    let (vad_model, mut backend) = real_models();
    let mut used = 0;
    for (name, raw, tick, preview) in &cases {
        let replay = Replay {
            vad_model: &vad_model,
            raw,
        };
        let expected = replay.today(&mut backend);
        let (text, kept, outcome) = replay.run(&mut backend, *tick, *preview);
        assert!(text == expected, "{name}: text differs, {outcome:?}");
        println!("identical: {name}, kept {kept}, windows {outcome:?}");
        // At most 200 ms unpolled, the 600 ms margin and one tick are missing.
        if *tick == TICK && kept > 240_000 + 24_000 {
            assert!(outcome.is_ok(), "{name}: {outcome:?}");
        }
        used += outcome.unwrap_or(0);
    }
    assert!(used > 150, "{used}");
}

/// The kept speech ends exactly on, or one sample around, the lengths that start
/// a decode ahead.
#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
#[test]
#[ignore = "needs the Core ML model"]
fn real_model_matches_when_the_speech_ends_on_a_window_edge() {
    let (_, mut backend) = real_models();
    let raw = Speech::new(5).take(60.0, 0);
    let edges = [240_000, 446_080, 652_160];
    for len in edges.iter().flat_map(|edge| [edge - 1, *edge, edge + 1]) {
        let kept = &raw[..len];
        let mut session = WindowDecode::default();
        session.begin(1);
        let snapshot = StreamSnapshot {
            segments: vec![(0, len)],
            scored_samples: len + 9_600,
        };
        while let Some(plan) = session.plan(1, &snapshot) {
            let from = plan.raw_start().unwrap_or(0);
            let ready = session.take_ready(1, &plan, &kept[from..]).unwrap();
            let decoded = backend.decode_ahead(&ready.samples, ready.index == 0);
            session.commit(1, ready.index, decoded);
        }
        if len == edges[2] {
            // The model was unloaded and loaded again during the recording.
            backend.reset();
            backend.load_model(&model()).unwrap();
        }
        let (text, outcome) = stop(&mut backend, session.take_final(1), kept, kept);
        let expected = backend.transcribe(kept, "auto", None, true).unwrap();
        assert!(text == expected, "{len}");
        println!("identical: {len} samples, windows {outcome:?}");
    }
}

/// Stops and cancels at random moments while a worker decodes windows, with the
/// backend shared behind a lock as in the app.
#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
#[test]
#[ignore = "needs the Core ML and ggml VAD models"]
fn real_models_match_when_stop_races_a_window_decode() {
    use std::sync::atomic::{AtomicBool, AtomicUsize};
    let (vad_model, backend) = real_models();
    let backend = Mutex::new(backend);
    let raw = Speech::new(23).take(90.0, 16_000);
    let params = SegmentParams::murmur(crate::vad::threshold_for_sensitivity(50));
    let slot = crate::vad_stream::StreamSlot::default();
    let session = Mutex::new(WindowDecode::default());
    let mut random = Random(29);
    let (mut used, mut waited) = (0, 0);
    for id in 1..=40_u64 {
        let scorer = crate::silero_ggml::GgmlScorer::new(vad_model.clone());
        assert!(slot.begin_with(id, scorer));
        session.lock_or_recover().begin(id);
        let (polled, stopped, decoding) = (
            AtomicUsize::new(0),
            AtomicBool::new(false),
            AtomicBool::new(false),
        );
        std::thread::scope(|scope| {
            scope.spawn(|| {
                while !stopped.load(Ordering::SeqCst) {
                    let at = polled.load(Ordering::SeqCst);
                    let end = (at + 8_000).min(raw.len());
                    if end == at || !slot.push(id, at, &raw[at..end]) {
                        break;
                    }
                    polled.store(end, Ordering::SeqCst);
                    let ready = prepare_window_decode(
                        id,
                        &session,
                        || slot.snapshot(id, params),
                        |from| PeekSince::Samples(raw[from..end].to_vec()),
                    );
                    let Some(ready) = ready else { continue };
                    let mut backend = backend.lock_or_recover();
                    if stopped.load(Ordering::SeqCst) {
                        break;
                    }
                    decoding.store(true, Ordering::SeqCst);
                    let decoded = backend.decode_ahead(&ready.samples, ready.index == 0);
                    session.lock_or_recover().commit(id, ready.index, decoded);
                    decoding.store(false, Ordering::SeqCst);
                }
            });
            std::thread::sleep(std::time::Duration::from_micros(
                random.below(600_000) as u64
            ));
            stopped.store(true, Ordering::SeqCst);
            waited += usize::from(decoding.load(Ordering::SeqCst));
            let handoff = slot.take(id);
            if id % 5 == 0 {
                // Cancelled mid-decode; the next recording starts at once.
                session.lock_or_recover().clear(id);
                return;
            }
            let clip = &raw[..(polled.load(Ordering::SeqCst) + random.below(4_000)).min(raw.len())];
            let replay = Replay {
                vad_model: &vad_model,
                raw: clip,
            };
            let batch =
                || crate::vad::filter_speech(vad_model.to_str().unwrap(), clip, params.threshold);
            let vad = crate::vad_stream::stop_vad(true, handoff, id, clip, params, batch);
            let mut backend = backend.lock_or_recover();
            let Ok(crate::vad::VadResult::Speech(kept)) = vad.0 else {
                return;
            };
            let ahead = session.lock_or_recover().take_final(id);
            let (text, outcome) = stop(&mut *backend, ahead, &kept, clip);
            used += outcome.unwrap_or(0);
            assert!(text == replay.today(&mut *backend), "race {id}");
        });
    }
    println!("{waited} of 40 stops landed in a decode; {used} windows reused");
    assert!(waited > 5 && used > 20);
}
