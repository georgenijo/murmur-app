//! Replays finished speech as if it were being dictated, through the functions
//! the recording and the stop path call, and reports what Stop had to wait for.
//! Time is simulated: a decode keeps the model busy for as long as it took.
//!
//! Used to hold every model to a limit on that wait: in
//! `recording_stop_speed_tests.rs` without a model, and with a real one in
//! `pipeline_comparison` and `sentence_accuracy`.

use super::*;
use crate::sentence_decode::SentenceDecode;
use crate::transcriber::TranscriptionBackend;
use crate::vad_stream::{SegmentParams, StreamSlot, StreamSnapshot};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::Instant;

const ID: u64 = 1;
/// How often the recording looks for something to decode.
const TICK: usize = SENTENCE_INTERVAL.as_millis() as usize * 16;
/// From this long before the end, the stop gesture keeps new decodes away.
const GESTURE: usize = 1_600;

fn ms(samples: usize) -> f64 {
    samples as f64 / 16.0
}

/// A model and how long it takes.
pub(crate) trait TimedModel: Send + Sync {
    fn decode(&mut self, samples: &[f32]) -> Result<(String, f64), String>;
}

/// A real model. It hears the same audio again and again when one recording is
/// stopped at many places, so every answer is kept with the time it took.
pub(crate) struct Remembered<'a> {
    backend: &'a mut dyn TranscriptionBackend,
    answers: HashMap<[u8; 32], (String, f64)>,
}

impl<'a> Remembered<'a> {
    pub fn new(backend: &'a mut dyn TranscriptionBackend) -> Self {
        Self {
            backend,
            answers: HashMap::new(),
        }
    }
}

impl TimedModel for Remembered<'_> {
    fn decode(&mut self, samples: &[f32]) -> Result<(String, f64), String> {
        use sha2::{Digest, Sha256};
        let mut hash = Sha256::new();
        for sample in samples {
            hash.update(sample.to_le_bytes());
        }
        let key = hash.finalize().into();
        if let Some(answer) = self.answers.get(&key) {
            return Ok(answer.clone());
        }
        let started = Instant::now();
        let text = self.backend.transcribe(samples, "auto", None, true)?;
        let answer = (text, started.elapsed().as_secs_f64() * 1_000.0);
        self.answers.insert(key, answer.clone());
        Ok(answer)
    }
}

/// What the voice detection hears in a recording: at every [`TICK`], and at Stop.
pub(crate) struct Heard {
    pub ticks: Vec<StreamSnapshot>,
    pub bounds: Vec<(usize, usize)>,
}

/// Runs the app's voice detection. `None` when Stop would find no speech.
pub(crate) fn hear(model: &Path, raw: &[f32]) -> Option<Heard> {
    let params = SegmentParams::murmur(vad::threshold_for_sensitivity(50));
    let slot = StreamSlot::default();
    slot.begin_with(ID, crate::silero_ggml::GgmlScorer::new(model.to_path_buf()));
    let mut ticks = Vec::new();
    for start in (0..raw.len()).step_by(TICK) {
        slot.push(ID, start, &raw[start..(start + TICK).min(raw.len())]);
        ticks.push(slot.snapshot(ID, params)?);
    }
    let batch = || Err("the incremental voice detection did not finish".to_string());
    let bounds = crate::vad_stream::stop_vad(true, slot.take(ID), ID, raw, params, batch).2?;
    Some(Heard { ticks, bounds })
}

/// What Stop waited for.
#[derive(Debug, Default)]
pub(crate) struct Stopped {
    pub text: String,
    /// A decode that was still running, then those started at Stop.
    pub wait_ms: f64,
    pub decode_ms: f64,
    /// Speech decoded at Stop, a second try included, and while speaking.
    pub decoded: usize,
    pub ahead: usize,
    /// All the speech.
    pub kept: usize,
}

struct AtStop<'a> {
    model: &'a mut dyn TimedModel,
    ms: f64,
    decoded: usize,
}

impl TranscriptionBackend for AtStop<'_> {
    fn name(&self) -> &str {
        "replay"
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
        let (text, ms) = self.model.decode(samples)?;
        self.ms += ms;
        self.decoded += samples.len();
        Ok(text)
    }
    fn token_count(&self, _: &str) -> Option<usize> {
        None
    }
    fn model_exists(&self) -> bool {
        true
    }
    fn models_dir(&self) -> Result<PathBuf, String> {
        Err("a replay has no models".into())
    }
    fn reset(&mut self) {}
}

/// Dictate `raw` and stop at its end. With `live_words` they are decoded too.
pub(crate) fn replay(
    model: &mut dyn TimedModel,
    settings: &dictation_context::TranscriptionSettings,
    raw: &[f32],
    heard: &Heard,
    live_words: bool,
) -> Result<Stopped, String> {
    let app_state = AppState::default();
    let overlap = crate::sentence_decode::applies(settings);
    let core_ml = settings.streaming_pipeline_enabled
        && model_runtime::stop_strategy(&settings.model_name) == Some(StopStrategy::CoreMl);
    let sentences = Mutex::new(SentenceDecode::default());
    if overlap {
        sentences.lock_or_recover().begin(ID);
    }
    if core_ml {
        app_state.stream_reuse.lock_or_recover().begin(ID);
    }

    let mut stopped = Stopped::default();
    let mut free_at = 0.0;
    let mut live_at = ms(PARTIAL_MIN_SAMPLES);
    let mut live_until = 0;
    for (tick, snapshot) in heard.ticks.iter().enumerate() {
        let end = (tick + 1) * TICK;
        if end + GESTURE > raw.len() {
            break;
        }
        if ms(end) < free_at {
            continue;
        }
        let snapshot = || {
            Some(StreamSnapshot {
                segments: snapshot.segments.clone(),
                scored_samples: snapshot.scored_samples,
            })
        };
        let peek = |from: usize| audio_lifecycle::PeekSince::Samples(raw[from..end].to_vec());
        let spoken = snapshot().and_then(|now| now.segments.last().map(|last| last.1));
        if live_words && ms(end) >= live_at && spoken > Some(live_until) {
            let window = &raw[end.saturating_sub(SHARED_PARTIAL_WINDOW_SAMPLES)..end];
            let (_, took) = model.decode(window)?;
            free_at = ms(end) + took;
            live_at = (free_at + took * f64::from(IDLE_PER_SHARED_DECODE))
                .max(ms(end) + PARTIAL_INTERVAL.as_millis() as f64);
            live_until = spoken.unwrap_or(0);
        } else if let Some(ready) = overlap
            .then(|| prepare_sentence_decode(ID, &sentences, snapshot, peek))
            .flatten()
        {
            let (text, took) = model.decode(&ready.samples)?;
            stopped.ahead += ready.samples.len();
            free_at = ms(end) + took;
            sentences.lock_or_recover().commit(ID, ready.end, Ok(text));
        } else if let Some((plan, piece)) = core_ml
            .then(|| prepare_stream_commit_from(&app_state, ID, |_| snapshot(), peek, 0.5))
            .flatten()
        {
            let (text, took) = model.decode(&piece)?;
            stopped.ahead += piece.len();
            free_at = ms(end) + took;
            let mut reuse = app_state.stream_reuse.lock_or_recover();
            let _ = reuse.commit(ID, plan, piece, &text);
        }
    }

    let bounds = &heard.bounds;
    let kept = if overlap {
        with_short_gaps(raw, bounds)
    } else {
        bounds
            .iter()
            .map(|&(start, end)| raw.get(start..end))
            .collect::<Option<Vec<_>>>()
            .map(|spans| spans.concat())
    }
    .ok_or("the voice detection does not fit the audio")?;
    stopped.kept = kept.len();
    stopped.wait_ms = (free_at - ms(raw.len())).max(0.0);
    let mut backend = AtStop {
        model,
        ms: 0.0,
        decoded: 0,
    };
    let finished = overlap
        .then(|| {
            let finished = sentences.lock_or_recover().take_final(ID, &kept);
            finish_sentences(&mut backend, settings, ID, &kept, finished)
        })
        .flatten();
    stopped.text = match finished {
        Some(attempt) => attempt.text,
        None => {
            let reuse = match core_ml {
                true => app_state
                    .stream_reuse
                    .lock_or_recover()
                    .take_final(ID, Some(bounds), &kept)
                    .map(Some),
                false => Ok(None),
            };
            decode_final_transcript(&mut backend, settings, &kept, raw, true, reuse)?
                .attempt
                .text
        }
    };
    stopped.decode_ms = backend.ms;
    stopped.decoded = backend.decoded;
    Ok(stopped)
}
