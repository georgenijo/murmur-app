//! Transcribe finished sentences while speaking, for Cohere Transcribe 2.
//!
//! That model always decodes all the audio it is given, so the wait at Stop grew
//! with the length of the dictation. While the user speaks, this module offers
//! the speech since the last finished sentence at each pause. If nothing was said
//! after the last decode, Stop has the text already.
//!
//! The model writes best with everything said before, so sentences are only
//! finished, and left out of later decodes, once [`LONG`] speech is open. A pause alone does
//! not end a sentence: decoded up to a pause for thought, the model still writes
//! a full stop there. So a sentence only counts as finished once a later decode,
//! which also heard what came next, ends it at the same words and goes on with a
//! new sentence. The later decode's text is kept. At Stop only the audio after the last finished sentence is left.
//!
//! The speech is the audio between the first and last of the incremental VAD's
//! segments, without long silences ([`fill_gaps`]). At Stop the final kept audio must start with exactly the samples
//! the finished sentences were decoded from, or the whole clip is decoded.
//!
//! State is keyed by recording id, no lock is held across inference, and nothing
//! logs audio or text.

use crate::stream_reuse::{Bounds, EDGE_MARGIN, MIN_PAUSE};
use crate::vad_stream::StreamSnapshot;

/// New speech before the next decode.
const MIN_NEW: usize = 2 * 16_000;
/// With this much new speech any gap between VAD segments will do, not only a
/// [`MIN_PAUSE`]: fluent speech leaves less than that between sentences.
const ANY_GAP: usize = 5 * 16_000;
/// Words before a full stop that two decodes must agree on, and how many more or
/// fewer words the later one may have written before them.
const SAME_WORDS: usize = 4;
const DRIFT: usize = 3;
/// Open speech from which on sentences are finished. Decoding this much takes
/// about 0.3 s on an M5 Pro.
const LONG: usize = 30 * 16_000;
/// Last words of a decode that more audio may change without it meaning anything.
const LOOSE_END: usize = 3;
/// Gaps between VAD segments up to this long are decoded too.
const KEEP_GAP: usize = 2 * 16_000;

/// `segments` with every gap up to [`KEEP_GAP`] added to the segment after it.
/// Quietly spoken words can score as silence. Without them the model does not
/// only miss those words, it makes up others that fit.
pub(crate) fn fill_gaps(segments: &[Bounds]) -> Vec<Bounds> {
    let mut before = None;
    segments
        .iter()
        .map(|&(start, end)| {
            let from = before
                .replace(end)
                .filter(|at| start.saturating_sub(*at) <= KEEP_GAP);
            (from.unwrap_or(start), end)
        })
        .collect()
}

/// Why Stop decoded the whole clip. Content-free; the `outcome` of
/// `pipeline.sentence_decode_outcome`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Reason {
    /// No session: Stop came before the first tick, or it was cancelled.
    Inactive,
    /// No sentence was known to be finished.
    NoSentence,
    DecodeError,
    /// The capture buffer was reset while recording.
    BufferReset,
    /// The final kept audio does not start with what was decoded.
    AudioMismatch,
    /// Decoding the rest at Stop failed or found no words.
    FinalDecodeError,
    /// The rest reads differently from what was heard while speaking.
    Disagreement,
}

impl Reason {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Inactive => "inactive",
            Self::NoSentence => "no_sentence",
            Self::DecodeError => "decode_error",
            Self::BufferReset => "buffer_reset",
            Self::AudioMismatch => "audio_mismatch",
            Self::FinalDecodeError => "final_decode_error",
            Self::Disagreement => "disagreement",
        }
    }
}

/// Whole VAD segments, with the gaps to keep, to add before the next decode.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Plan {
    first: usize,
    segments: Vec<Bounds>,
}

impl Plan {
    /// Where to start reading the raw recording.
    pub fn raw_start(&self) -> usize {
        self.segments[0].0
    }
}

/// Speech to decode: everything kept since the last finished sentence.
#[derive(Debug)]
pub(crate) struct Ready {
    pub end: usize,
    pub samples: Vec<f32>,
}

/// What Stop may use.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Finished {
    pub text: String,
    /// Where the audio that is left to decode starts; `None` when `text` already
    /// covers all of it.
    pub rest: Option<usize>,
    pub sentences: usize,
    /// What the last decode while speaking read in the audio from `rest` on.
    pub heard: String,
}

/// Whether `text` starts like what was `heard`, counting words with their case
/// and punctuation. Cut off from the speech before it, the model sometimes drops
/// all punctuation and mishears words it had right before.
pub(crate) fn agrees(heard: &str, text: &str) -> bool {
    let mut heard: Vec<&str> = heard.split_whitespace().collect();
    heard.truncate(heard.len().saturating_sub(LOOSE_END));
    let allowed = (heard.len() * 3 / 20).max(1);
    let longest = heard.len() + allowed;
    let text: Vec<&str> = text.split_whitespace().take(longest).collect();
    // Edit distance to the closest start of `text`.
    let mut row: Vec<usize> = (0..=text.len()).collect();
    for (index, left) in heard.iter().enumerate() {
        let mut diagonal = std::mem::replace(&mut row[0], index + 1);
        for (at, right) in text.iter().enumerate() {
            let edits = (diagonal + usize::from(left != right))
                .min(row[at] + 1)
                .min(row[at + 1] + 1);
            diagonal = std::mem::replace(&mut row[at + 1], edits);
        }
    }
    row.into_iter().min().is_some_and(|edits| edits <= allowed)
}

/// Whether this recording decodes sentences while speaking. Always on for the
/// model; pauses come from the incremental VAD, so not with the VAD off.
pub(crate) fn applies(settings: &crate::dictation_context::TranscriptionSettings) -> bool {
    settings.model_name == crate::transcriber::COHERE_MODEL_NAME
        && crate::vad::is_enabled(settings.vad_sensitivity)
        && (settings.streaming_pipeline_enabled || settings.incremental_vad_enabled)
}

#[derive(Default)]
pub(crate) struct SentenceDecode {
    id: u64,
    failed: Option<Reason>,
    /// VAD segments moved into `kept`.
    segments: usize,
    /// Kept speech so far: a prefix of the final kept audio.
    kept: Vec<f32>,
    /// Finished sentences, and where in `kept` they end.
    text: String,
    cut: usize,
    sentences: usize,
    /// Decodes since `cut`: where in `kept` each ended, and its text.
    open: Vec<(usize, String)>,
}

pub(crate) fn join(a: &str, b: &str) -> String {
    match (a, b) {
        ("", text) | (text, "") => text.to_string(),
        _ => format!("{a} {b}"),
    }
}

/// Split `later` where `earlier` ended, if both end a sentence there with the same
/// words and `later` goes on with a new one.
fn split<'a>(later: &'a str, earlier: &str) -> Option<(&'a str, &'a str)> {
    if !earlier.ends_with(['.', '?', '!']) {
        return None;
    }
    let old: Vec<&str> = earlier.split(' ').collect();
    let new: Vec<&str> = later.split(' ').collect();
    let same = &old[old.len().saturating_sub(SAME_WORDS)..];
    let drift = if same.len() < SAME_WORDS { 0 } else { DRIFT };
    let words = (same.len()..new.len())
        .filter(|&words| {
            words.abs_diff(old.len()) <= drift
                && new[words - same.len()..words] == *same
                && new[words].starts_with(char::is_uppercase)
        })
        .min_by_key(|&words| words.abs_diff(old.len()))?;
    let end = new[..words]
        .iter()
        .map(|word| word.len() + 1)
        .sum::<usize>()
        - 1;
    Some((&later[..end], &later[end + 1..]))
}

impl SentenceDecode {
    fn ended(id: u64, reason: Reason) -> Self {
        Self {
            id,
            failed: Some(reason),
            ..Self::default()
        }
    }

    /// Start a session for `id`. Repeating it, also after the session ended, or
    /// passing an older id changes nothing.
    pub fn begin(&mut self, id: u64) {
        if id > self.id {
            *self = Self {
                id,
                ..Self::default()
            };
        }
    }

    /// The recording ended or was cancelled; its state is never used.
    pub fn clear(&mut self, id: u64) {
        if self.id == id {
            *self = Self::ended(id, Reason::Inactive);
        }
    }

    pub fn fail(&mut self, id: u64, reason: Reason) {
        if self.is_active(id) {
            *self = Self::ended(id, reason);
        }
    }

    pub fn is_active(&self, id: u64) -> bool {
        id != 0 && self.id == id && self.failed.is_none()
    }

    /// The next decode: up to the latest pause, once enough was said since the
    /// last one. The longer a sentence stays open the more is needed, so decoding
    /// it again and again stays proportional to its length.
    pub fn plan(&self, id: u64, snapshot: &StreamSnapshot) -> Option<Plan> {
        if !self.is_active(id) {
            return None;
        }
        let new = snapshot.segments.get(self.segments..)?;
        let filled = fill_gaps(&snapshot.segments);
        let filled = &filled[self.segments..];
        let decoded = self.open.last().map_or(self.cut, |(end, _)| *end);
        let needed = MIN_NEW.max((decoded - self.cut) / 4);
        let mut waiting = self.kept.len() - decoded;
        let mut last = None;
        for (index, &(start, end)) in filled.iter().enumerate() {
            waiting += end - start;
            let pause = match new.get(index + 1) {
                Some(next) => waiting >= ANY_GAP || next.0.saturating_sub(end) >= MIN_PAUSE,
                None => snapshot.scored_samples.saturating_sub(end) >= EDGE_MARGIN,
            };
            if waiting >= needed && pause {
                last = Some(index);
            }
        }
        last.map(|last| Plan {
            first: self.segments,
            segments: filled[..=last].to_vec(),
        })
    }

    /// Add `plan`'s speech, given the raw samples from [`Plan::raw_start`] on, and
    /// return what to decode.
    pub fn take_ready(&mut self, id: u64, plan: &Plan, raw: &[f32]) -> Option<Ready> {
        if !self.is_active(id) || plan.first != self.segments {
            return None;
        }
        let from = plan.raw_start();
        let spans: Option<Vec<&[f32]>> = plan
            .segments
            .iter()
            .map(|(start, end)| raw.get(start - from..end - from))
            .collect();
        let Some(spans) = spans else {
            self.fail(id, Reason::BufferReset);
            return None;
        };
        for span in spans {
            self.kept.extend_from_slice(span);
        }
        self.segments += plan.segments.len();
        Some(Ready {
            end: self.kept.len(),
            samples: self.kept[self.cut..].to_vec(),
        })
    }

    /// Record a decode of the audio up to `end`. Valid even when Stop was pressed
    /// meanwhile: Stop waits for the backend, then takes this session.
    pub fn commit(&mut self, id: u64, end: usize, decoded: Result<String, String>) {
        if !self.is_active(id) || end != self.kept.len() {
            return;
        }
        let Ok(decoded) = decoded else {
            self.fail(id, Reason::DecodeError);
            return;
        };
        let mut open = decoded.trim();
        let finished = (0..self.open.len())
            .rev()
            .filter(|_| end - self.cut >= LONG)
            .find_map(|index| Some((index, split(open, &self.open[index].1)?)));
        if let Some((index, (sentences, rest))) = finished {
            let later = self.open.split_off(index + 1);
            let (cut, earlier) = self.open.remove(index);
            self.text = join(&self.text, sentences);
            self.cut = cut;
            self.sentences += 1;
            self.open = later
                .into_iter()
                .filter_map(|(end, text)| Some((end, split(&text, &earlier)?.1.to_string())))
                .collect();
            open = rest;
        }
        self.open.push((end, open.to_string()));
    }

    /// Consume the session at Stop, given the final kept audio.
    pub fn take_final(&mut self, id: u64, kept: &[f32]) -> Result<Finished, Reason> {
        if self.id != id || id == 0 {
            return Err(Reason::Inactive);
        }
        let mut session = std::mem::replace(self, Self::ended(id, Reason::Inactive));
        if let Some(reason) = session.failed {
            return Err(reason);
        }
        if let Some((end, text)) = session.open.last() {
            if !text.is_empty() && *end == kept.len() && session.kept == kept {
                return Ok(Finished {
                    text: join(&session.text, text),
                    rest: None,
                    sentences: session.sentences,
                    heard: String::new(),
                });
            }
        }
        if session.cut == 0 {
            return Err(Reason::NoSentence);
        }
        if kept.len() <= session.cut || kept[..session.cut] != session.kept[..session.cut] {
            return Err(Reason::AudioMismatch);
        }
        Ok(Finished {
            text: session.text,
            rest: Some(session.cut),
            sentences: session.sentences,
            heard: session.open.pop().map(|(_, text)| text).unwrap_or_default(),
        })
    }
}

/// Emitted once per recording made with the model. `sentences` were finished
/// before Stop; `decoded_samples` were left for Stop.
pub(crate) fn emit_outcome(
    recording_id: u64,
    outcome: &'static str,
    sentences: usize,
    decoded_samples: usize,
) {
    tracing::info!(
        target: "pipeline",
        event_code = "pipeline.sentence_decode_outcome",
        recording_id,
        outcome,
        sentence_count = sentences as u64,
        decoded_ms = (decoded_samples / 16) as u64,
        "sentence decode outcome"
    );
}

#[cfg(test)]
#[path = "sentence_decode_tests.rs"]
mod tests;
