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

/// Decode as often as `snapshot` allows.
fn drain(session: &mut WindowDecode, id: u64, snapshot: &StreamSnapshot, raw: &[f32]) {
    while let Some(plan) = session.plan(id, snapshot) {
        let from = plan.raw_start().unwrap_or(0);
        let ready = session.take_ready(id, &plan, &raw[from..]).unwrap();
        assert_eq!(ready.samples.len(), FIRST + ready.index * STEP);
        session.commit(id, ready.index, Ok(()));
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
        let same = session
            .kept
            .iter()
            .zip(&kept)
            .all(|(a, b)| a.to_bits() == b.to_bits());
        assert!(same, "case {case}");
        let decodes = session.decodes;
        match session.take_final(1) {
            Ok(()) => {
                // Everything that could be ready was: only the end is left.
                assert!(
                    kept.len() < FIRST + decodes * STEP + EDGE_MARGIN + 20_000 + WINDOW_SAMPLES
                );
                used += 1;
            }
            Err(reason) => {
                assert_eq!(reason, Reason::NoWindows, "case {case}");
                assert!(kept.len() < FIRST + EDGE_MARGIN + 20_000 + WINDOW_SAMPLES);
            }
        }
    }
    assert!(used > 30, "only {used} cases reached a window");
}

#[test]
fn a_decode_waits_for_a_window_of_settled_speech() {
    let raw = vec![0.5; 600_000];
    let mut session = WindowDecode::default();
    session.begin(1);
    // One unbroken segment whose settled part ends exactly at `settled`.
    let at = |settled: usize| snapshot(&[(0, settled + EDGE_MARGIN)], settled + EDGE_MARGIN);
    assert_eq!(session.plan(1, &at(FIRST - 1)), None);
    drain(&mut session, 1, &at(FIRST), &raw);
    assert_eq!(session.decodes, 1);
    assert_eq!(session.plan(1, &at(FIRST + STEP - 1)), None);
    drain(&mut session, 1, &at(FIRST + STEP), &raw);
    assert_eq!(session.decodes, 2);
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
    session.commit(1, 1, Ok(()));
    assert_eq!(session.decodes, 1, "an older recording changes nothing");
    assert_eq!(session.take_final(1), Err(Reason::Inactive));
    assert_eq!(session.take_final(2), Ok(()));
    assert_eq!(session.take_final(2), Err(Reason::Inactive));

    // Cancelled during a decode: the late result is dropped, the next is fresh.
    session.begin(3);
    let plan = session.plan(3, &ready).unwrap();
    assert!(session.take_ready(3, &plan, &raw).is_some());
    session.clear(3);
    session.begin(3);
    session.commit(3, 0, Ok(()));
    assert_eq!(session.take_final(3), Err(Reason::Inactive));
    session.begin(4);
    session.commit(3, 0, Ok(()));
    assert!(session.is_active(4) && session.decodes == 0 && session.kept.is_empty());

    session.commit(4, 0, Err("failed".into()));
    assert_eq!(session.take_final(4), Err(Reason::DecodeError));
    session.begin(5);
    let plan = session.plan(5, &ready).unwrap();
    assert!(session.take_ready(5, &plan, &raw[..1_000]).is_none());
    assert_eq!(session.take_final(5), Err(Reason::BufferReset));
}

#[test]
fn the_kept_copy_is_bounded_on_a_long_recording() {
    let raw = vec![0.5; FIRST + (MAX_DECODES + 3) * STEP];
    let mut session = WindowDecode::default();
    session.begin(1);
    let all = snapshot(&[(0, raw.len())], raw.len());
    drain(&mut session, 1, &all, &raw);
    assert_eq!(session.decodes, MAX_DECODES);
    assert!(session.kept.capacity() * 4 < 24_000_000);
    assert_eq!(session.take_final(1), Ok(()));
}
