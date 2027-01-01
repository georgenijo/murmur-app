//! No model may make Stop wait longer and longer as a dictation grows. Every
//! model in the catalog is driven through the production code with a scripted
//! backend, so adding or switching a model cannot lose this unnoticed.
#![cfg(test)]

use super::stop_replay::{replay, Heard, Stopped, TimedModel};
use super::*;
use crate::model_runtime::MODEL_DEFINITIONS;
use crate::vad_stream::StreamSnapshot;

const S: usize = 16_000;
/// The most speech that may be left to decode at Stop, however long the
/// dictation: about 0.2 s of work for Cohere Transcribe 2 on an M5 Pro.
const LIMIT: usize = 17 * S;
/// The models that decode everything at Stop. Do not add a new one: give it
/// `StopStrategy::Overlap`, which needs nothing but `transcribe`.
const WHOLE_CLIP: [&str; 6] = [
    "parakeet-tdt-0.6b-v2-fp16",
    "tiny.en",
    "base.en",
    "small.en",
    "medium.en",
    "large-v3-turbo",
];

struct Word {
    start: usize,
    end: usize,
    text: String,
}

/// A way to speak: words per sentence, and the silence after a sentence and
/// after every ninth word.
#[derive(Clone, Copy)]
struct Manner {
    sentence: usize,
    after_sentence: usize,
    after_nine: usize,
}

const NORMAL: Manner = Manner {
    sentence: 14,
    after_sentence: 11_200,
    after_nine: 0,
};
/// Stops to think in the middle of sentences.
const THINKING: Manner = Manner {
    sentence: 17,
    after_sentence: 8_000,
    after_nine: 14_400,
};
/// One long stretch of speech without a gap.
const FLUENT: Manner = Manner {
    sentence: 20,
    after_sentence: 0,
    after_nine: 0,
};

/// 120 s of speech at about 160 words a minute.
fn speech(manner: Manner) -> Vec<Word> {
    let mut words: Vec<Word> = Vec::new();
    let mut at = S / 2;
    while at < 121 * S {
        let index = words.len();
        let first = index.is_multiple_of(manner.sentence);
        let last = (index + 1).is_multiple_of(manner.sentence);
        let end = at + 4_800 + index % 5 * 600;
        words.push(Word {
            start: at,
            end,
            text: format!(
                "{}{}{}",
                if first { "W" } else { "w" },
                index * 37 % 101,
                if last { "." } else { "" }
            ),
        });
        at = end
            + if last {
                manner.after_sentence
            } else if (index + 1).is_multiple_of(9) {
                manner.after_nine
            } else {
                0
            };
    }
    words
}

/// Voice detection of the first `until` samples, with the app's 120 ms around it.
fn segments(words: &[Word], until: usize) -> Vec<(usize, usize)> {
    let mut segments: Vec<(usize, usize)> = Vec::new();
    for word in words.iter().take_while(|word| word.start < until) {
        let (start, end) = (word.start - 1_920, (word.end + 1_920).min(until));
        match segments.last_mut() {
            Some(last) if start <= last.1 => last.1 = end,
            _ => segments.push((start, end)),
        }
    }
    segments
}

/// Reads the words off audio whose samples count up, as a model would: a decode
/// starts with a capital and ends with a full stop.
struct Script<'a> {
    words: &'a [Word],
}

impl TimedModel for Script<'_> {
    fn decode(&mut self, samples: &[f32]) -> Result<(String, f64), String> {
        let at = |sample: usize| samples.partition_point(|value| (*value as usize) < sample);
        let heard = |word: &&Word| {
            let (start, end) = (at(word.start), at(word.end));
            end - start == word.end - word.start && end <= samples.len()
        };
        let mut text = self
            .words
            .iter()
            .filter(heard)
            .map(|word| word.text.as_str())
            .collect::<Vec<_>>()
            .join(" ");
        if text.starts_with('w') {
            text.replace_range(..1, "W");
        }
        if !text.is_empty() && !text.ends_with('.') {
            text.push('.');
        }
        // Cohere Transcribe 2 on an M5 Pro, from 223 decodes.
        let ms = 60.0 + 5.7 * samples.len() as f64 / S as f64 + 0.29 * text.len() as f64;
        Ok((text, ms))
    }
}

fn settings(model: &str) -> dictation_context::TranscriptionSettings {
    dictation_context::TranscriptionSettings {
        model_name: model.into(),
        language: "auto".into(),
        vad_sensitivity: 50,
        prompt: None,
        vocabulary: Vec::new(),
        smart_punctuation: true,
        // Decoding while speaking is behind this setting for Core ML models.
        streaming_pipeline_enabled: true,
        incremental_vad_enabled: true,
        decode_during_speech_enabled: false,
    }
}

/// Dictate for `length` samples and stop.
fn stop(model: &str, words: &[Word], length: usize) -> Stopped {
    let raw: Vec<f32> = (0..length).map(|sample| sample as f32).collect();
    let ticks = (1..=length / 3_200)
        .map(|tick| StreamSnapshot {
            segments: segments(words, tick * 3_200),
            scored_samples: tick * 3_200,
        })
        .collect();
    let heard = Heard {
        ticks,
        bounds: segments(words, length),
    };
    replay(&mut Script { words }, &settings(model), &raw, &heard, false).unwrap()
}

fn words(text: &str) -> Vec<String> {
    let plain = |word: &str| word.trim_end_matches('.').to_lowercase();
    text.split_whitespace().map(plain).collect()
}

#[test]
fn no_model_decodes_more_at_stop_the_longer_the_dictation() {
    for definition in MODEL_DEFINITIONS {
        let model = definition.model_name;
        let manners: &[Manner] = match definition.stop {
            StopStrategy::Overlap => &[NORMAL, THINKING, FLUENT],
            // It needs pauses, and takes a full stop that is taken back later as a
            // reason to decode the whole clip, which is quick on the Neural Engine.
            StopStrategy::CoreMl => &[NORMAL],
            StopStrategy::WholeClip(reason) => {
                assert!(WHOLE_CLIP.contains(&model), "{model} needs a stop strategy");
                assert!(!reason.is_empty());
                continue;
            }
        };
        assert!(
            !WHOLE_CLIP.contains(&model),
            "{model} is no exception any more"
        );
        for (manner, spoken) in manners.iter().map(|manner| speech(*manner)).enumerate() {
            // A step that shares no factor with the speech, to stop everywhere in it.
            for length in (10 * S..120 * S).step_by(5 * S + 1_234) {
                let stopped = stop(model, &spoken, length);
                assert!(
                    stopped.decoded <= LIMIT,
                    "{model}, manner {manner}: {:.1} s left after {:.1} s",
                    stopped.decoded as f64 / S as f64,
                    length as f64 / S as f64,
                );
                // All of this is for nothing if words get lost or doubled.
                let whole = stop("tiny.en", &spoken, length);
                assert_eq!(words(&stopped.text), words(&whole.text), "{model} {length}");
                assert_eq!(whole.decoded, whole.kept);
            }
        }
    }
}

#[test]
fn a_stop_after_a_pause_has_nothing_left_to_decode() {
    for definition in MODEL_DEFINITIONS {
        if definition.stop != StopStrategy::Overlap {
            continue;
        }
        let spoken = speech(NORMAL);
        for end in [3, 8, 14, 20] {
            // Stop 0.7 s after the last word of a sentence, before the next one.
            let end = end * NORMAL.sentence - 1;
            let said = &spoken[..=end];
            let stopped = stop(definition.model_name, said, said[end].end + 11_200);
            assert_eq!(stopped.decoded, 0);
            assert!(stopped.wait_ms < 100.0, "waited {} ms", stopped.wait_ms);
        }
    }
}

#[test]
fn the_decoding_while_speaking_stays_bounded() {
    for manner in [NORMAL, THINKING, FLUENT] {
        let stopped = stop(transcriber::COHERE_MODEL_NAME, &speech(manner), 118 * S);
        assert!(
            stopped.ahead <= 7 * stopped.kept,
            "{:.1} times the speech",
            stopped.ahead as f64 / stopped.kept as f64
        );
    }
}
