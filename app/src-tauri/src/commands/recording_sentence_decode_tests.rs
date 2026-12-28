//! Finishing sentences while speaking, through the functions the ticker and the
//! stop path call.
#![cfg(test)]

use super::tests::test_state;
use super::*;
use crate::audio_lifecycle::PeekSince;
use crate::sentence_decode::{applies, Finished, Reason, SentenceDecode};
use crate::transcriber::{TranscriptionBackend, COHERE_MODEL_NAME, COREML_MODEL_NAME};
use crate::vad_stream::StreamSnapshot;
use std::path::PathBuf;

/// Answers from a script and records how much audio it was given.
#[derive(Default)]
struct Scripted {
    answers: Vec<Result<&'static str, &'static str>>,
    calls: Vec<usize>,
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
        smart_punctuation: bool,
    ) -> Result<String, String> {
        assert!(smart_punctuation, "sentences need their punctuation");
        self.calls.push(samples.len());
        self.answers.remove(0).map(Into::into).map_err(Into::into)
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

/// The settings a recording freezes at its start.
fn resolve(
    model: &str,
    vad_sensitivity: u32,
    streaming: bool,
    smart_punctuation: bool,
) -> dictation_context::TranscriptionSettings {
    let state = test_state(AppState::default());
    {
        let mut dictation = state.app_state.dictation.lock_or_recover();
        dictation.model_name = model.into();
        dictation.vad_sensitivity = vad_sensitivity;
        dictation.streaming_pipeline_enabled = streaming;
        dictation.incremental_vad_enabled = false;
        dictation.smart_punctuation = smart_punctuation;
    }
    let destination = select_recording_destination(
        &crate::frontmost::DeliveryTargetSnapshot::Incomplete,
        crate::smart_destination::Snapshot::Disabled,
    );
    resolve_recording_context(&state.app_state, destination)
        .transcription
        .clone()
}

#[test]
fn every_cohere_recording_with_voice_detection_finishes_sentences() {
    for streaming in [false, true] {
        let settings = resolve(COHERE_MODEL_NAME, 50, streaming, true);
        // The pauses come from the incremental VAD, so it always runs.
        assert!(settings.incremental_vad_enabled && applies(&settings));
        assert!(!applies(&resolve(COHERE_MODEL_NAME, 0, streaming, true)));
        let other = resolve(COREML_MODEL_NAME, 50, streaming, true);
        assert!(!other.incremental_vad_enabled && !applies(&other));
    }
}

fn finish(
    smart_punctuation: bool,
    answers: Vec<Result<&'static str, &'static str>>,
    finished: Result<Finished, Reason>,
) -> (Option<String>, Vec<usize>) {
    let settings = resolve(COHERE_MODEL_NAME, 50, false, smart_punctuation);
    let mut backend = Scripted {
        answers,
        ..Default::default()
    };
    let attempt = finish_sentences(&mut backend, &settings, 1, &[0.1; 1_000], finished);
    (attempt.map(|attempt| attempt.text), backend.calls)
}

#[test]
fn stop_decodes_only_what_is_left_or_the_whole_clip() {
    let finished = |rest| {
        Ok(Finished {
            text: "One, two.".into(),
            rest,
            sentences: 1,
            heard: "Three. And then some more".into(),
        })
    };
    let (text, calls) = finish(true, vec![Ok(" Three. ")], finished(Some(600)));
    assert_eq!(text.as_deref(), Some("One, two. Three."));
    assert_eq!(calls, [400]);

    let (text, _) = finish(false, vec![Ok("Three.")], finished(Some(600)));
    assert_eq!(text.as_deref(), Some("One two Three"));

    let (text, calls) = finish(true, vec![], finished(None));
    assert_eq!(text.as_deref(), Some("One, two."));
    assert!(calls.is_empty());

    // The rest reads differently from before, has no words, or fails to decode;
    // or nothing was finished.
    let other = vec![Ok("free and then some more")];
    assert_eq!(finish(true, other, finished(Some(600))).0, None);
    assert_eq!(finish(true, vec![Ok(" ")], finished(Some(600))).0, None);
    assert_eq!(finish(true, vec![Err("x")], finished(Some(600))).0, None);
    let (text, calls) = finish(true, vec![], Err(Reason::NoSentence));
    assert!(text.is_none() && calls.is_empty());
}

#[test]
fn the_decoded_audio_keeps_short_gaps_only() {
    let samples: Vec<f32> = (0..100_000).map(|sample| sample as f32).collect();
    let bounds = [(1_000, 20_000), (26_400, 40_000), (90_000, 95_000)];
    let kept = with_short_gaps(&samples, &bounds).unwrap();
    assert_eq!(
        kept,
        [&samples[1_000..40_000], &samples[90_000..95_000]].concat()
    );
    assert_eq!(with_short_gaps(&samples, &[(0, 100_001)]), None);
}

#[test]
fn only_a_lost_buffer_ends_the_session() {
    let session = Mutex::new(SentenceDecode::default());
    let snapshot = || {
        Some(StreamSnapshot {
            segments: vec![(16_000, 64_000)],
            scored_samples: 80_000,
        })
    };
    let unreachable = || -> Option<StreamSnapshot> { panic!("no session") };
    assert!(prepare_sentence_decode(1, &session, unreachable, |_| panic!()).is_none());
    session.lock_or_recover().begin(1);
    assert!(prepare_sentence_decode(1, &session, || None, |_| panic!()).is_none());
    assert!(prepare_sentence_decode(1, &session, snapshot, |_| PeekSince::NotCurrent).is_none());
    let ready = prepare_sentence_decode(1, &session, snapshot, |from| {
        assert_eq!(from, 16_000);
        PeekSince::Samples(vec![0.5; 64_000])
    });
    assert_eq!(ready.unwrap().samples.len(), 48_000);

    session.lock_or_recover().begin(2);
    assert!(prepare_sentence_decode(2, &session, snapshot, |_| PeekSince::Reset).is_none());
    let taken = session.lock_or_recover().take_final(2, &[]);
    assert_eq!(taken, Err(Reason::BufferReset));
}

/// Seconds; errors of the whole clip and of the finished sentences, each as words
/// and with punctuation; milliseconds; sentences.
#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
type Row = (usize, [usize; 2], [usize; 2], [u128; 3], usize);

/// Scores the production path on speech with known words. Prints numbers only.
/// `MURMUR_VAD_MODEL`, `MURMUR_SENTENCE_CLIPS` (a folder of 16 kHz `x.wav` files,
/// each with the words in `x.txt`), an installed model, and the speech helper
/// next to the test binary:
/// `cargo test --lib sentence_accuracy -- --ignored --nocapture`
#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
#[test]
#[ignore = "needs the installed model and speech with known words"]
fn sentence_accuracy() {
    let vad_model = PathBuf::from(std::env::var_os("MURMUR_VAD_MODEL").unwrap());
    let clips = std::env::var_os("MURMUR_SENTENCE_CLIPS").unwrap();
    let settings = resolve(COHERE_MODEL_NAME, 50, false, true);
    let params =
        crate::vad_stream::SegmentParams::murmur(crate::vad::threshold_for_sensitivity(50));
    let mut backend = crate::transcriber::CohereBackend::new();
    backend.load_model(COHERE_MODEL_NAME).unwrap();
    let _ = backend.transcribe(&[0.0; 16_000], "auto", None, true);
    let mut rows: Vec<Row> = Vec::new();
    let mut paths: Vec<_> = std::fs::read_dir(clips)
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .filter(|path| path.extension().is_some_and(|kind| kind == "wav"))
        .collect();
    paths.sort();
    for (index, path) in paths.iter().enumerate() {
        let id = index as u64 + 1;
        let wav = std::fs::read(path).unwrap();
        let raw = crate::transcriber::parse_wav_to_samples(&wav).unwrap();
        let words = std::fs::read_to_string(path.with_extension("txt")).unwrap();
        let slot = crate::vad_stream::StreamSlot::default();
        let session = Mutex::new(SentenceDecode::default());
        session.lock_or_recover().begin(id);
        assert!(slot.begin_with(id, crate::silero_ggml::GgmlScorer::new(vad_model.clone())));
        let mut ahead_ms = 0;
        for at in (0..raw.len()).step_by(3_200) {
            let end = (at + 3_200).min(raw.len());
            assert!(slot.push(id, at, &raw[at..end]));
            let ready = prepare_sentence_decode(
                id,
                &session,
                || slot.snapshot(id, params),
                |from| PeekSince::Samples(raw[from..end].to_vec()),
            );
            if let Some(ready) = ready {
                let started = std::time::Instant::now();
                let decoded = backend.transcribe(&ready.samples, "auto", None, true);
                ahead_ms += started.elapsed().as_millis();
                session.lock_or_recover().commit(id, ready.end, decoded);
            }
        }
        let batch =
            || -> Result<crate::vad::VadResult, String> { panic!("incremental VAD failed") };
        let stopped = crate::vad_stream::stop_vad(true, slot.take(id), id, &raw, params, batch);
        let Some(kept) = stopped.2.and_then(|bounds| with_short_gaps(&raw, &bounds)) else {
            continue;
        };
        let started = std::time::Instant::now();
        let whole = backend.transcribe(&kept, "auto", None, true).unwrap();
        let whole_ms = started.elapsed().as_millis();
        let finished = session.lock_or_recover().take_final(id, &kept);
        let sentences = finished.as_ref().map_or(0, |finished| finished.sentences);
        let started = std::time::Instant::now();
        let text = finish_sentences(&mut backend, &settings, id, &kept, finished).map_or_else(
            || backend.transcribe(&kept, "auto", None, true).unwrap(),
            |a| a.text,
        );
        let ms = started.elapsed().as_millis();
        rows.push((
            raw.len() / 16_000,
            [errors(&words, &whole, false), errors(&words, &whole, true)],
            [errors(&words, &text, false), errors(&words, &text, true)],
            [whole_ms, ms, ahead_ms],
            sentences,
        ));
    }
    println!("seconds | words wrong, with punctuation: whole, now | ms at stop: whole, now, ahead | sentences");
    for row in &rows {
        println!(
            "{:3} | {:?} {:?} | {:?} | {}",
            row.0, row.1, row.2, row.3, row.4
        );
    }
    let sum = |pick: fn(&Row) -> usize| -> usize { rows.iter().map(pick).sum() };
    println!(
        "total: {} s, words wrong {} -> {}, with punctuation {} -> {}, sentences {}",
        sum(|row| row.0),
        sum(|row| row.1[0]),
        sum(|row| row.2[0]),
        sum(|row| row.1[1]),
        sum(|row| row.2[1]),
        sum(|row| row.4),
    );
}

/// Word edits between two texts; with `exact`, case and punctuation count too.
#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
fn errors(reference: &str, text: &str, exact: bool) -> usize {
    let tokens = |text: &str| -> Vec<String> {
        let mut tokens = vec![String::new()];
        for c in text.chars() {
            if c.is_alphanumeric() || c == '\'' {
                let last = tokens.last_mut().unwrap();
                match exact {
                    true => last.push(c),
                    false => last.extend(c.to_lowercase()),
                }
            } else {
                if exact && ".,?!".contains(c) {
                    tokens.push(c.into());
                }
                tokens.push(String::new());
            }
        }
        tokens.retain(|token| !token.is_empty());
        tokens
    };
    let (a, b) = (tokens(reference), tokens(text));
    let mut row: Vec<usize> = (0..=b.len()).collect();
    for (i, left) in a.iter().enumerate() {
        let mut diagonal = std::mem::replace(&mut row[0], i + 1);
        for (j, right) in b.iter().enumerate() {
            let best = (diagonal + usize::from(left != right))
                .min(row[j] + 1)
                .min(row[j + 1] + 1);
            diagonal = std::mem::replace(&mut row[j + 1], best);
        }
    }
    row[b.len()]
}

#[test]
fn live_words_leave_the_model_idle_most_of_the_time() {
    use std::time::{Duration, Instant};
    let start = Instant::now();
    let at = |ms| start + Duration::from_millis(ms);
    let mut pace = LiveWordsPace::default();
    assert!(!pace.begin(at(0), Some(9)), "Live Words is off");
    pace.wanted = true;
    assert!(pace.begin(at(0), Some(9)));
    assert!(!pace.begin(at(50), Some(20)), "one decode at a time");
    pace.end(at(100), Duration::from_millis(100));
    assert!(
        !pace.begin(at(499), Some(20)),
        "idle for four times as long"
    );
    assert!(!pace.begin(at(500), Some(9)), "nothing new was said");
    assert!(pace.begin(at(500), Some(20)));
    pace.end(at(510), Duration::from_millis(10));
    // Without voice detection there is no telling.
    assert!(pace.begin(at(600), None));
    pace.end(at(600), Duration::ZERO);
    assert!(pace.begin(at(600), None));
}
