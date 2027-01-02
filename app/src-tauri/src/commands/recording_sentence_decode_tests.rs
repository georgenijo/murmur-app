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
fn every_cohere_recording_with_voice_detection_decodes_while_speaking() {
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
            known: "We should go.".into(),
            heard: "Three. And then some more".into(),
        })
    };
    // The known words lead to the new ones, with the punctuation heard last.
    let rest = vec![Ok(" We should go, Three. And so. ")];
    let (text, calls) = finish(true, rest.clone(), finished(Some(600)));
    assert_eq!(
        text.as_deref(),
        Some("One, two. We should go, Three. And so.")
    );
    assert_eq!(calls, [400]);
    let (text, _) = finish(false, rest, finished(Some(600)));
    assert_eq!(text.as_deref(), Some("One two We should go Three And so"));

    // They read a little differently: what is left was decoded well all the same.
    let other = vec![Ok("We should got. Three. And then some more.")];
    let (text, _) = finish(true, other, finished(Some(600)));
    let all = "One, two. We should got. Three. And then some more.";
    assert_eq!(text.as_deref(), Some(all));

    let (text, calls) = finish(true, vec![], finished(None));
    assert_eq!(text.as_deref(), Some("One, two."));
    assert!(calls.is_empty());

    // The rest reads differently from before, has no words, or fails to decode;
    // or nothing could be left out.
    let other = vec![Ok("we should go free and then some more")];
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

/// Replays recordings through the production path and compares the text with a
/// decode of the whole clip, and with the known words when `x.txt` is there.
/// Prints numbers only, so it may run on private recordings.
///
/// `MURMUR_VAD_MODEL`, `MURMUR_SENTENCE_CLIPS` (a folder of 16 kHz `x.wav` files),
/// an installed model, and the speech helper next to the test binary. Optional:
/// `MURMUR_SENTENCE_PART=1/3` takes every third clip, `MURMUR_SENTENCE_MIN_S` the
/// longer ones, and `MURMUR_SENTENCE_LIVE=1` also decodes live words:
/// `cargo test --lib sentence_accuracy -- --ignored --nocapture`
#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
#[test]
#[ignore = "needs the installed model and recorded speech"]
fn sentence_accuracy() {
    use super::stop_replay::{hear, replay, Remembered, TimedModel};
    let var = |name: &str| std::env::var(format!("MURMUR_{name}")).ok();
    let vad_model = PathBuf::from(var("VAD_MODEL").unwrap());
    let part = var("SENTENCE_PART").unwrap_or("0/1".into());
    let (part, parts) = part.split_once('/').unwrap();
    let (part, parts): (usize, usize) = (part.parse().unwrap(), parts.parse().unwrap());
    let shortest: usize = var("SENTENCE_MIN_S").map_or(0, |s| s.parse().unwrap());
    let live_words = var("SENTENCE_LIVE").is_some();
    let settings = resolve(COHERE_MODEL_NAME, 50, false, true);
    let mut backend = crate::transcriber::CohereBackend::new();
    backend.load_model(COHERE_MODEL_NAME).unwrap();
    let _ = backend.transcribe(&[0.0; 16_000], "auto", None, true);
    let mut model = Remembered::new(&mut backend);
    let mut paths: Vec<_> = std::fs::read_dir(var("SENTENCE_CLIPS").unwrap())
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .filter(|path| path.extension().is_some_and(|kind| kind == "wav"))
        .collect();
    paths.sort();
    /// Up to this many seconds: stop times, and those of the whole clip.
    const LENGTHS: [usize; 6] = [10, 20, 30, 45, 75, usize::MAX];
    let mut times = [const { (Vec::new(), Vec::new()) }; LENGTHS.len()];
    let (mut clips, mut said, mut known, mut changed) = (0, 0, 0, 0);
    // Word edits, without and with punctuation.
    let (mut moved, mut jitter) = ([0; 2], [0; 2]);
    let (mut wrong_whole, mut wrong_now) = ([0; 2], [0; 2]);
    let (mut left, mut kept, mut ahead, mut twice) = (0, 0, 0, 0);
    for path in paths.iter().skip(part).step_by(parts) {
        let wav = std::fs::read(path).unwrap();
        let Ok(raw) = crate::transcriber::parse_wav_to_samples(&wav) else {
            continue;
        };
        if raw.len() < shortest * 16_000 {
            continue;
        }
        let Some(heard) = hear(&vad_model, &raw) else {
            continue;
        };
        let speech = with_short_gaps(&raw, &heard.bounds).unwrap();
        let (whole, whole_ms) = model.decode(&speech).unwrap();
        // How much the model changes its mind over nothing.
        let (again, _) = model.decode(&speech[800..]).unwrap();
        let stopped = replay(&mut model, &settings, &raw, &heard, live_words).unwrap();
        for (index, exact) in [false, true].into_iter().enumerate() {
            moved[index] += errors(&whole, &stopped.text, exact);
            jitter[index] += errors(&whole, &again, exact);
        }
        changed += usize::from(errors(&whole, &stopped.text, true) > 0);
        if let Ok(words) = std::fs::read_to_string(path.with_extension("txt")) {
            known += words.split_whitespace().count();
            for (index, exact) in [false, true].into_iter().enumerate() {
                wrong_whole[index] += errors(&words, &whole, exact);
                wrong_now[index] += errors(&words, &stopped.text, exact);
            }
        }
        clips += 1;
        said += whole.split_whitespace().count();
        left += stopped.decoded;
        kept += stopped.kept;
        ahead += stopped.ahead;
        twice += usize::from(stopped.decoded > stopped.kept);
        let length = raw.len() / 16_000;
        let bucket = LENGTHS.iter().position(|most| length < *most).unwrap();
        times[bucket].0.push(stopped.wait_ms + stopped.decode_ms);
        times[bucket].1.push(whole_ms);
    }
    println!("under | clips | ms at stop: median, 90% | whole clip: median");
    for (most, (now, whole)) in LENGTHS.iter().zip(&mut times) {
        if now.is_empty() {
            continue;
        }
        now.sort_by(f64::total_cmp);
        whole.sort_by(f64::total_cmp);
        let at = |values: &[f64], share: usize| {
            values[(values.len() * share / 100).min(values.len() - 1)]
        };
        let most = if *most == usize::MAX {
            "more".into()
        } else {
            format!("{most} s")
        };
        println!(
            "{most:>5} | {:3} | {:.0}, {:.0} | {:.0}",
            now.len(),
            at(now, 50),
            at(now, 90),
            at(whole, 50)
        );
    }
    println!(
        "{clips} clips, {said} words. Edits from the whole-clip decode, without and with \
         punctuation: {moved:?} in {changed} clips; of the whole clip without its first 50 ms: \
         {jitter:?}"
    );
    println!("{known} known words, wrong: whole clip {wrong_whole:?}, now {wrong_now:?}");
    println!(
        "{:.1} of {:.1} s left at stop, {:.1} times the speech decoded before, {twice} decoded twice",
        left as f64 / 16e3 / clips as f64,
        kept as f64 / 16e3 / clips as f64,
        ahead as f64 / kept as f64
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
