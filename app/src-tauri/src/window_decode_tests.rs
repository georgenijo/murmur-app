#![cfg(test)]
use super::*;
use crate::vad_stream::{
    IncrementalVad, ScoreError, SegmentParams, WindowScorer, STATE_LEN, WINDOW_SAMPLES,
};

/// Reads a window's speech probability from its first sample.
struct FirstSample;

impl WindowScorer for FirstSample {
    fn score(
        &mut self,
        window: &[f32; WINDOW_SAMPLES],
        _: &mut [f32; STATE_LEN],
    ) -> Result<f32, ScoreError> {
        Ok(window[0])
    }
}

/// Deterministic pseudo-random numbers (splitmix64).
struct Random(u64);

impl Random {
    fn below(&mut self, limit: usize) -> usize {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        ((z ^ (z >> 31)) % limit as u64) as usize
    }
}

const PARAMS: SegmentParams = SegmentParams {
    threshold: 0.5,
    min_speech_ms: 250,
    min_silence_ms: 100,
    speech_pad_ms: crate::vad::SPEECH_PAD_MS,
};

/// Runs of speech, doubt and silence of random length. Every sample is unique
/// within its run so that a shifted window cannot compare equal.
fn recording(seconds: usize, longest_run: usize, random: &mut Random) -> Vec<f32> {
    let mut samples = Vec::with_capacity(seconds * 16_000);
    while samples.len() < seconds * 16_000 {
        let level = [0.9, 0.9, 0.42, 0.1][random.below(4)];
        for _ in 0..(1 + random.below(longest_run)) * WINDOW_SAMPLES {
            samples.push(level + (samples.len() % 65_536) as f32 * 1e-6);
        }
    }
    samples.truncate(seconds * 16_000 - random.below(WINDOW_SAMPLES));
    samples
}

fn snapshot(segments: &[(usize, usize)], scored_samples: usize) -> StreamSnapshot {
    StreamSnapshot {
        segments: segments.to_vec(),
        scored_samples,
    }
}

/// Decode every window `snapshot` allows; the "tokens" are the index.
fn drain(session: &mut WindowDecode, id: u64, snapshot: &StreamSnapshot, raw: &[f32]) {
    while let Some(plan) = session.plan(id, snapshot) {
        let from = plan.raw_start().unwrap_or(0);
        let window = session.take_window(id, &plan, &raw[from..]).unwrap();
        let context = if window.index > 0 { CONTEXT } else { 0 };
        assert_eq!(window.samples.len(), WINDOW + context);
        session.commit(id, window.index, Ok(vec![[window.index as i32; 4]]));
    }
}

/// The property everything rests on: whatever the pauses, the speech taken while
/// recording is a prefix of the final kept speech.
#[test]
fn speech_taken_while_recording_is_always_a_prefix_of_the_final_kept_speech() {
    let mut random = Random(3);
    let mut used = 0;
    for case in 0..60 {
        // From choppy speech (runs under 0.3 s) to long unbroken stretches.
        let longest_run = [8, 30, 200, 1_500][case % 4];
        let raw = recording(40 + random.below(120), longest_run, &mut random);
        let mut vad = IncrementalVad::new(FirstSample);
        let mut session = WindowDecode::default();
        session.begin(1);
        while vad.consumed() < raw.len() {
            let end = (vad.consumed() + 1 + random.below(20_000)).min(raw.len());
            vad.push(&raw[vad.consumed()..end]).unwrap();
            drain(&mut session, 1, &vad.snapshot(PARAMS), &raw);
        }
        let Ok(crate::vad::VadResult::Speech(kept)) =
            vad.finish(&raw, PARAMS).map(|finished| finished.result)
        else {
            continue;
        };
        assert!(session.kept.len() <= kept.len(), "case {case}");
        assert!(
            bits_equal(&session.kept, &kept[..session.kept.len()]),
            "case {case}"
        );
        match session.take_final(1, &kept) {
            Ok(windows) => {
                // Everything that could be ready was: at most the last two
                // windows (the last one, and one inside the margin) are left.
                let total = (kept.len() - WINDOW).div_ceil(STRIDE) + 1;
                assert!(windows.len() + 2 >= total, "{} of {total}", windows.len());
                used += 1;
            }
            Err(reason) => {
                assert_eq!(reason, Reason::NoWindows, "case {case}");
                assert!(kept.len() < SINGLE_PASS_MAX + EDGE_MARGIN + 20_000);
            }
        }
    }
    assert!(used > 30, "only {used} cases reached a window");
}

#[test]
fn a_window_waits_until_it_cannot_be_the_last_one() {
    let raw = vec![0.5; 600_000];
    let mut session = WindowDecode::default();
    session.begin(1);
    // One unbroken segment whose settled part ends exactly at `settled`.
    let at = |settled: usize| snapshot(&[(0, settled + EDGE_MARGIN)], settled + EDGE_MARGIN);
    // FluidAudio decodes up to 240,000 samples in one pass: no window yet.
    assert_eq!(session.plan(1, &at(WINDOW + 1)), None);
    assert_eq!(session.plan(1, &at(SINGLE_PASS_MAX)), None);
    drain(&mut session, 1, &at(SINGLE_PASS_MAX + 1), &raw);
    assert_eq!(session.decoded.len(), 1);
    // Ending exactly on the second window's edge makes it the last window.
    let edge = window_end(1);
    assert_eq!(session.plan(1, &at(edge)), None);
    drain(&mut session, 1, &at(edge + 1), &raw);
    assert_eq!(session.decoded.len(), 2);
    // Stop one sample past the edge may use both; on the edge, neither.
    let clip = |len: usize| raw[..len].to_vec();
    let mut on_edge = WindowDecode::default();
    std::mem::swap(&mut on_edge, &mut session);
    session.id = 1;
    session.kept = on_edge.kept.clone();
    session.decoded = on_edge.decoded.clone();
    assert_eq!(
        on_edge.take_final(1, &clip(edge)),
        Err(Reason::AudioMismatch)
    );
    assert_eq!(session.take_final(1, &clip(edge + 1)).unwrap().len(), 2);
}

#[test]
fn one_changed_bit_anywhere_in_the_decoded_audio_uses_the_whole_clip() {
    let raw: Vec<f32> = (0..500_000).map(|i| (i % 7_919) as f32 * 1e-5).collect();
    let decoded = || {
        let mut session = WindowDecode::default();
        session.begin(1);
        drain(
            &mut session,
            1,
            &snapshot(&[(0, raw.len())], raw.len()),
            &raw,
        );
        session
    };
    let covered = window_end(decoded().decoded.len() - 1);
    assert_eq!(covered, window_end(1));
    // Not multiples of 64: the strided check in `vad_stream` would miss them.
    for changed in [1, 4_097, 200_003, covered - 1] {
        let mut kept = raw.clone();
        kept[changed] = f32::from_bits(kept[changed].to_bits() ^ 1);
        assert_eq!(
            decoded().take_final(1, &kept),
            Err(Reason::AudioMismatch),
            "{changed}"
        );
    }
    // Zero and minus zero compare equal as numbers but are different samples.
    let mut kept = raw.clone();
    assert_eq!(kept[0].to_bits(), 0);
    kept[0] = -0.0;
    assert_eq!(decoded().take_final(1, &kept), Err(Reason::AudioMismatch));
    // Audio after the decoded windows is decoded at Stop, so it may differ.
    let mut kept = raw.clone();
    kept[covered] = 0.25;
    assert_eq!(decoded().take_final(1, &kept).unwrap().len(), 2);
}

#[test]
fn a_session_belongs_to_one_recording_and_is_used_once() {
    let raw = vec![0.5; 300_000];
    let ready = snapshot(&[(0, raw.len())], raw.len());
    let mut session = WindowDecode::default();
    assert_eq!(session.plan(1, &ready), None, "never begun");
    session.begin(2);
    drain(&mut session, 2, &ready, &raw);
    session.begin(1);
    session.clear(1);
    session.commit(1, 1, Ok(Vec::new()));
    assert_eq!(
        session.decoded.len(),
        1,
        "an older recording changes nothing"
    );
    assert_eq!(session.take_final(1, &raw), Err(Reason::Inactive));
    assert_eq!(session.take_final(2, &raw).unwrap().len(), 1);
    assert_eq!(session.take_final(2, &raw), Err(Reason::Inactive));

    // Cancelled during a decode: the late result is dropped, the next is fresh.
    session.begin(3);
    let plan = session.plan(3, &ready).unwrap();
    assert!(session.take_window(3, &plan, &raw).is_some());
    session.clear(3);
    session.begin(3);
    session.commit(3, 0, Ok(Vec::new()));
    assert_eq!(session.take_final(3, &raw), Err(Reason::Inactive));
    session.begin(4);
    session.commit(3, 0, Ok(Vec::new()));
    assert!(session.is_active(4) && session.decoded.is_empty() && session.kept.is_empty());

    session.commit(4, 0, Err("failed".into()));
    assert_eq!(session.take_final(4, &raw), Err(Reason::DecodeError));
    session.begin(5);
    let plan = session.plan(5, &ready).unwrap();
    assert!(session.take_window(5, &plan, &raw[..1_000]).is_none());
    assert_eq!(session.take_final(5, &raw), Err(Reason::BufferReset));
}

#[test]
fn the_kept_copy_is_bounded_on_a_long_recording() {
    let raw = vec![0.5; window_end(MAX_WINDOWS + 3)];
    let mut session = WindowDecode::default();
    session.begin(1);
    drain(
        &mut session,
        1,
        &snapshot(&[(0, raw.len())], raw.len()),
        &raw,
    );
    assert_eq!(session.decoded.len(), MAX_WINDOWS);
    assert!(session.kept.capacity() * 4 < 54_000_000);
    // The windows that were decoded still count.
    assert_eq!(session.take_final(1, &raw).unwrap().len(), MAX_WINDOWS);
}

/// `WindowDecoder.swift` ports private code from exactly this FluidAudio version.
/// Before changing it, follow `crates/fluidaudio-rs/README.md`.
#[test]
fn fluid_audio_is_the_version_the_window_decoder_was_ported_from() {
    let resolved = include_str!("../crates/fluidaudio-rs/Package.resolved");
    let package = include_str!("../crates/fluidaudio-rs/Package.swift");
    assert!(resolved.contains("d302273d49ef4d8914b27f20d342be482e8810f1"));
    assert!(package.contains("FluidAudio.git\", exact: \"0.14.1\""));
}
