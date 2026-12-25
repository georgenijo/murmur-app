#![cfg(test)]
use super::*;
use crate::vad::VadResult;
use crate::vad_stream::{
    stop_vad, FallbackReason, IncrementalVad, SegmentParams, StreamHandoff, StreamSlot,
};

/// Deterministic pseudo-random numbers (splitmix64).
struct Random(u64);

impl Random {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }

    /// In `-1.0..1.0`.
    fn signed(&mut self) -> f32 {
        (self.next() >> 40) as f32 / (1_u32 << 23) as f32 - 1.0
    }

    fn below(&mut self, limit: usize) -> usize {
        (self.next() % limit as u64) as usize
    }
}

/// The real file layout with made-up weights, so the bit-for-bit comparison
/// with whisper.cpp runs everywhere, without the downloaded model.
fn synthetic_model() -> Vec<u8> {
    let mut random = Random(1);
    let mut file = Vec::new();
    let int = |file: &mut Vec<u8>, value: i32| file.extend(value.to_le_bytes());
    int(&mut file, MAGIC);
    int(&mut file, MODEL_TYPE.len() as i32);
    file.extend(MODEL_TYPE);
    for value in HPARAMS {
        int(&mut file, value);
    }
    for (name, kind, shape) in TENSORS {
        int(&mut file, 3);
        int(&mut file, name.len() as i32);
        int(&mut file, kind as i32);
        for size in shape {
            int(&mut file, size);
        }
        file.extend(name.as_bytes());
        for _ in 0..shape.iter().product::<i32>() {
            if kind == F16 {
                // A normal half float of either sign: 2^-6 up to 2^-2, larger
                // in the output layer so the probability swings with the audio.
                let bits = random.next();
                let smallest = if name.ends_with("decoder.2.weight") {
                    15
                } else {
                    9
                };
                let exponent = smallest + (bits >> 16) % 4;
                let half = (bits & 0x83ff) as u16 | (exponent as u16) << 10;
                file.extend(half.to_le_bytes());
            } else {
                file.extend((random.signed() * 0.2).to_le_bytes());
            }
        }
    }
    file
}

struct Model {
    _dir: tempfile::TempDir,
    path: PathBuf,
}

fn installed(file: &[u8]) -> Model {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("model.bin");
    std::fs::write(&path, file).unwrap();
    Model { _dir: dir, path }
}

fn scorer(path: &Path) -> IncrementalVad<GgmlScorer> {
    IncrementalVad::new(GgmlScorer::new(path.to_path_buf()))
}

fn noise(len: usize, level: f32, seed: u64) -> Vec<f32> {
    let mut random = Random(seed);
    (0..len).map(|_| random.signed() * level).collect()
}

/// Tone bursts and gaps of random length over a noise floor.
fn bursts(len: usize, seed: u64) -> Vec<f32> {
    let mut random = Random(seed);
    let mut samples = noise(len, 0.01, seed ^ 1);
    let mut at = 0;
    while at < len {
        let (burst, gap) = (4_000 + random.below(40_000), random.below(24_000));
        let (level, pitch) = (random.signed().abs() * 0.6, 90 + random.below(300));
        for (n, sample) in samples[at..(at + burst).min(len)].iter_mut().enumerate() {
            let phase = (n * pitch % 16_000) as f32 / 16_000.0 * std::f32::consts::TAU;
            *sample += level * (phase.sin() + 0.5 * (3.0 * phase).sin());
        }
        at += burst + gap;
    }
    samples
}

/// whisper.cpp's own whole-clip probabilities.
fn batch_probabilities(path: &Path, samples: &[f32]) -> Vec<f32> {
    let mut params = whisper_rs::WhisperVadContextParams::default();
    params.set_n_threads(1);
    params.set_use_gpu(false);
    let mut context =
        whisper_rs::WhisperVadContext::new(path.to_str().unwrap(), params).expect("VAD context");
    context.detect_speech(samples).expect("batch VAD");
    context.probabilities().to_vec()
}

fn bits(values: &[f32]) -> Vec<u32> {
    values.iter().map(|value| value.to_bits()).collect()
}

/// A threshold this clip crosses often, whatever the model's output range.
fn median(probabilities: &[f32]) -> f32 {
    let mut sorted = probabilities.to_vec();
    sorted.sort_by(f32::total_cmp);
    sorted[sorted.len() / 2]
}

fn same(a: &VadResult, b: &VadResult) -> bool {
    match (a, b) {
        (VadResult::Speech(a), VadResult::Speech(b)) => bits(a) == bits(b),
        (VadResult::NoSpeech, VadResult::NoSpeech) => true,
        _ => false,
    }
}

/// Score `samples` in random chunks, leave a random tail for Stop, and require
/// the batch VAD's exact probabilities, segments and kept audio. Also checks the
/// contract decode reuse relies on: a segment that ends 9,600 samples before the
/// scored length is final.
fn assert_matches_batch(path: &Path, name: &str, samples: &[f32], thresholds: &[f32], seed: u64) {
    let expected = batch_probabilities(path, samples);
    let mut whole = scorer(path);
    whole.push(samples).unwrap();
    let scored = whole.probabilities().len();
    assert_eq!(
        bits(whole.probabilities()),
        bits(&expected[..scored]),
        "{name}: probabilities"
    );
    for &threshold in thresholds {
        let mut random = Random(seed);
        let params = SegmentParams::murmur(threshold);
        let (batch, bounds) =
            crate::vad::filter_speech_with_segments(path.to_str().unwrap(), samples, threshold)
                .unwrap();
        let mut vad = scorer(path);
        let polled = samples.len() - random.below(16_000.min(samples.len()));
        let mut at = 0;
        let mut next_check = 0;
        while at < polled {
            let end = (at + 1 + random.below(6_400)).min(polled);
            vad.push(&samples[at..end]).unwrap();
            at = end;
            if at >= next_check {
                next_check = at + samples.len() / 40;
                let snapshot = vad.snapshot(params);
                let stable = snapshot
                    .segments
                    .iter()
                    .take_while(|(_, end)| end + 9_600 <= snapshot.scored_samples);
                for (index, segment) in stable.enumerate() {
                    assert_eq!(bounds.get(index), Some(segment), "{name}: stable prefix");
                }
            }
        }
        let finished = vad.finish(samples, params).unwrap();
        assert_eq!(finished.total_windows, expected.len(), "{name}");
        assert_eq!(finished.bounds, bounds, "{name} at {threshold}: segments");
        assert!(same(&finished.result, &batch), "{name}: kept audio");
    }
}

#[test]
fn matches_the_batch_vad_bit_for_bit_at_any_chunk_size() {
    let model = installed(&synthetic_model());
    for (seed, len) in [(1, 1), (2, 511), (3, 512), (4, 80_137), (5, 960_001)] {
        let samples = bursts(len, seed);
        let threshold = median(&batch_probabilities(&model.path, &samples));
        assert_matches_batch(&model.path, "bursts", &samples, &[threshold, 0.5], seed);
    }
    let silence = vec![0.0; 80_000];
    assert_matches_batch(&model.path, "silence", &silence, &[0.5], 6);

    // The comparison means something: windows differ and speech is found.
    let samples = bursts(960_001, 5);
    let probabilities = batch_probabilities(&model.path, &samples);
    let distinct: std::collections::HashSet<_> = bits(&probabilities).into_iter().collect();
    assert!(distinct.len() > probabilities.len() / 2);
    let threshold = median(&probabilities);
    let (_, bounds) =
        crate::vad::filter_speech_with_segments(model.path.to_str().unwrap(), &samples, threshold)
            .unwrap();
    assert!(bounds.len() > 3, "{} segments", bounds.len());
}

#[test]
fn other_vad_users_and_an_idle_unload_do_not_touch_a_recordings_state() {
    let model = installed(&synthetic_model());
    let path = model.path.to_str().unwrap();
    let (samples, other) = (bursts(160_000, 7), noise(32_000, 0.4, 8));
    let expected = batch_probabilities(&model.path, &samples);
    let mut recording = scorer(&model.path);
    let mut second = scorer(&model.path);
    for (index, chunk) in samples.chunks(16_000).enumerate() {
        recording.push(chunk).unwrap();
        // File, preview and meeting VAD, another stream, then the idle unload.
        crate::vad::filter_speech(path, &other, 0.5).unwrap();
        crate::vad::has_speech(path, &other, 0.5).unwrap();
        second.push(&other).unwrap();
        if index % 3 == 0 {
            crate::vad::unload();
        }
    }
    let scored = recording.probabilities().len();
    assert_eq!(bits(recording.probabilities()), bits(&expected[..scored]));
}

#[test]
fn a_deleted_model_only_matters_before_the_first_window() {
    let model = installed(&synthetic_model());
    let samples = bursts(48_000, 9);
    let mut loaded = scorer(&model.path);
    loaded.push(&samples[..16_000]).unwrap();
    let mut late = scorer(&model.path);
    late.push(&samples[..100]).unwrap();
    std::fs::remove_file(&model.path).unwrap();
    let params = SegmentParams::murmur(0.5);
    assert!(loaded.finish(&samples[..40_000], params).is_ok());
    assert_eq!(
        late.finish(&samples[..16_000], params).err(),
        Some(FallbackReason::Inference)
    );
}

#[test]
fn a_file_that_is_not_the_expected_model_is_refused() {
    let good = synthetic_model();
    assert!(parse(&good).is_ok());
    let changed = |at: usize, value: u8| {
        let mut file = good.clone();
        file[at] = value;
        file
    };
    let duplicated = {
        let last = TENSORS[14].0.len() + 6 * 4 + 4;
        [&good[..], &good[good.len() - last..]].concat()
    };
    let missing_last = good[..good.len() - (TENSORS[14].0.len() + 6 * 4 + 4)].to_vec();
    for (name, file) in [
        ("empty", Vec::new()),
        ("zeros", vec![0; good.len()]),
        ("truncated", good[..good.len() - 1].to_vec()),
        ("magic", changed(0, 0)),
        ("type", changed(8, b'x')),
        ("window size", changed(30, 0xff)),
        ("tensor name", changed(8 + 10 + 22 * 4 + 6 * 4, b'x')),
        ("tensor shape", changed(8 + 10 + 22 * 4 + 3 * 4, 0xff)),
        ("duplicate tensor", duplicated),
        ("missing tensor", missing_last),
    ] {
        assert!(parse(&file).is_err(), "{name}");
        let model = installed(&file);
        let mut vad = scorer(&model.path);
        assert!(vad.push(&[0.0; WINDOW_SAMPLES]).is_err(), "{name}");
    }
}

#[test]
fn the_arena_has_room_to_spare() {
    let file = synthetic_model();
    let model = Silero::build(&parse(&file).unwrap()).unwrap();
    // SAFETY: the context is alive; this only reads its counters.
    let used = unsafe { sys::ggml_used_mem(model._arena.0) };
    assert!(used < ARENA_BYTES / 2, "{used} bytes used");
}

/// Stop at a random point of a push that is still running: the answer is the
/// batch VAD's, or a fallback to it.
#[test]
fn stop_racing_a_poll_gives_the_batch_answer() {
    let model = installed(&synthetic_model());
    let samples = bursts(320_000, 10);
    let threshold = median(&batch_probabilities(&model.path, &samples));
    let params = SegmentParams::murmur(threshold);
    let path = model.path.to_str().unwrap();
    let batch = crate::vad::filter_speech(path, &samples, threshold).unwrap();
    let slot = StreamSlot::<GgmlScorer>::default();
    let mut random = Random(11);
    let mut used = 0;
    for id in 1..=30 {
        assert!(slot.begin_with(id, GgmlScorer::new(model.path.clone())));
        let handoff = std::thread::scope(|scope| {
            scope.spawn(|| {
                let mut at = 0;
                while at < samples.len() {
                    let end = (at + 3_200).min(samples.len());
                    if !slot.push(id, at, &samples[at..end]) {
                        break;
                    }
                    at = end;
                }
            });
            std::thread::sleep(std::time::Duration::from_micros(random.next() % 40_000));
            slot.take(id)
        });
        let (result, outcome, bounds) = stop_vad(true, handoff, id, &samples, params, || {
            crate::vad::filter_speech(path, &samples, threshold)
        });
        assert!(same(&result.unwrap(), &batch), "{outcome}");
        assert_eq!(bounds.is_some(), outcome == "used");
        assert!(matches!(outcome, "used" | "backlog"), "{outcome}");
        used += usize::from(outcome == "used");
        // A worker still finishing its poll cannot touch the next recording.
        assert!(!slot.push(id, 0, &samples[..100]));
    }
    println!("stream used in {used} of 30 races");
}

fn stop(path: &Path, vad: StreamHandoff<GgmlScorer>, samples: &[f32]) -> &'static str {
    let params = SegmentParams::murmur(0.5);
    let batch = || crate::vad::filter_speech(path.to_str().unwrap(), samples, 0.5);
    let expected = batch().unwrap();
    let (result, outcome, _) = stop_vad(true, Some(vad), 1, samples, params, batch);
    assert!(same(&result.unwrap(), &expected), "{outcome}");
    outcome
}

#[test]
fn a_changed_or_starved_recording_uses_the_batch_vad() {
    let model = installed(&synthetic_model());
    let samples = bursts(160_000, 12);
    let polled = |upto: usize| {
        let slot = StreamSlot::<GgmlScorer>::default();
        assert!(slot.begin_with(1, GgmlScorer::new(model.path.clone())));
        assert!(slot.push(1, 0, &samples[..upto]));
        slot.take(1).unwrap()
    };
    // Polls stopped answering (starved, or the input device changed).
    assert_eq!(stop(&model.path, polled(64_000), &samples), "backlog");
    // The buffer was reset and refilled with other audio.
    let refilled = bursts(160_000, 13);
    assert_eq!(
        stop(&model.path, polled(150_000), &refilled),
        "prefix_mismatch"
    );
    // It was reset and is still shorter than what was scored.
    assert_eq!(
        stop(&model.path, polled(150_000), &samples[..90_000]),
        "length_mismatch"
    );
    // The same capture reinterpreted at another device's sample rate.
    let resampled = crate::audio::resample(&bursts(480_000, 12), 44_100, 16_000);
    assert_eq!(
        stop(&model.path, polled(150_000), &resampled),
        "prefix_mismatch"
    );
}

/// The real model over public synthetic speech, silence and noise, 5 s to 3 h.
/// `MURMUR_VAD_MODEL=<ggml-silero-v5.1.2.bin> cargo test --release --lib
/// silero_ggml -- --ignored`. Prints only names, lengths and counts.
#[test]
#[ignore = "needs the ggml VAD model; the 3 h clips take about three minutes"]
fn real_model_matches_the_batch_vad_up_to_three_hours() {
    let path = PathBuf::from(std::env::var_os("MURMUR_VAD_MODEL").expect("MURMUR_VAD_MODEL"));
    let audio = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../bench/audio");
    let mut continuous = Vec::new();
    let mut paused = Vec::new();
    for name in ["xxlong", "xlong", "long", "medium", "numbers", "short"] {
        let wav = std::fs::read(audio.join(format!("{name}.wav"))).unwrap();
        let samples = crate::transcriber::parse_wav_to_samples(&wav).unwrap();
        continuous.extend_from_slice(&samples);
        paused.extend(samples);
        paused.extend([0.0; 27_321]);
    }
    let thresholds = [30, 50, 70].map(crate::vad::threshold_for_sensitivity);
    let cases: Vec<(String, Vec<f32>, &[f32])> = [5, 15, 60, 600, 10_800]
        .into_iter()
        .flat_map(|seconds| {
            let len = seconds * 16_000 + 137;
            let cycle = |source: &[f32]| source.iter().cycle().take(len).copied().collect();
            let mut noisy: Vec<f32> = cycle(&paused);
            for (sample, noise) in noisy.iter_mut().zip(noise(len, 0.05, seconds as u64)) {
                *sample += noise;
            }
            // Three sensitivities up to 10 min; the default alone at 3 h.
            let thresholds = if seconds > 600 {
                &thresholds[1..2]
            } else {
                &thresholds[..]
            };
            [
                (format!("silence {seconds}s"), vec![0.0; len], thresholds),
                (
                    format!("continuous {seconds}s"),
                    cycle(&continuous),
                    thresholds,
                ),
                (format!("paused {seconds}s"), cycle(&paused), thresholds),
                (format!("noisy {seconds}s"), noisy, thresholds),
            ]
        })
        .collect();
    let next = std::sync::atomic::AtomicUsize::new(0);
    std::thread::scope(|scope| {
        for _ in 0..4 {
            scope.spawn(|| loop {
                let index = next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                let Some((name, samples, thresholds)) = cases.get(index) else {
                    break;
                };
                assert_matches_batch(&path, name, samples, thresholds, index as u64 + 1);
                println!(
                    "identical: {name} ({} windows)",
                    samples.len().div_ceil(512)
                );
            });
        }
    });
}
