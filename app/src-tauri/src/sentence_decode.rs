//! Transcribe while speaking, for models that decode all the audio they are given.
//!
//! With such a model the wait at Stop grows with the dictation. While the user
//! speaks, this module offers the latest speech at each pause, and now and then
//! when there is none. If nothing was said after the last decode, Stop has the
//! text already. Otherwise it decodes only the end.
//!
//! A decode is trusted up to where an earlier one ended, once it also heard
//! [`RIGHT`] more speech: up to a pause for thought the model writes a full stop
//! that it takes back when it hears the rest. Later decodes leave that part out,
//! except for its last [`LEFT`] or more. The model needs to hear what was said
//! before, or it drops punctuation and mishears words. That speech has its text
//! already, so its words show where the new ones begin ([`resume`]).
//!
//! The speech is the audio between the first and last of the incremental VAD's
//! segments, without long silences ([`fill_gaps`]). At Stop the final kept audio
//! must start with exactly the samples the trusted text was decoded from, and its
//! end must read like what was heard before, or the whole clip is decoded.
//!
//! State is keyed by recording id, no lock is held across inference, and nothing
//! logs audio or text.

use crate::stream_reuse::{Bounds, EDGE_MARGIN, MIN_PAUSE};
use crate::vad_stream::StreamSnapshot;

/// New speech before the next decode at a pause the user has already ended. At a
/// pause that is still going on any new speech will do: Stop may come next.
const MIN_NEW: usize = 2 * 16_000;
/// Silence after the last VAD segment that counts as a pause.
const QUIET: usize = 3_200;
/// With this much new speech any gap between VAD segments will do, not only a
/// [`MIN_PAUSE`]: fluent speech leaves less than that between sentences.
const ANY_GAP: usize = 3 * 16_000;
/// With this much new speech and no gap at all, it is cut at its quietest place
/// in the last [`SEARCH`].
const TALKING: usize = 3 * 16_000;
const SEARCH: usize = 16_000;
/// The next decode also waits for this share of what it would decode again, so
/// that the work stays bounded when nothing can be left out. The second is for a
/// pause that is still going on.
const SHARE: usize = 8;
const PAUSED_SHARE: usize = 20;
/// Words before a place in the text that two decodes must agree on, and how many
/// more or fewer words the later one may have written before them.
const SAME_WORDS: usize = 4;
const DRIFT: usize = 3;
/// Nothing is left out of a decode shorter than this.
const WHOLE: usize = 12 * 16_000;
/// Speech a decode must have heard after a place to be trusted before it.
const RIGHT: usize = 4 * 16_000;
/// Trusted speech that is decoded again for the words after it, and how much more
/// of it to start at a sentence.
const LEFT: usize = 4 * 16_000;
const TO_SENTENCE: usize = 3 * 16_000;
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
    /// Nothing could be left out yet.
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

/// Speech to add before the next decode, with the gaps to keep.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Plan {
    from: usize,
    spans: Vec<Bounds>,
    /// The speech goes on: end at the quietest place near the end instead.
    talking: bool,
}

impl Plan {
    /// Where to start reading the raw recording.
    pub fn raw_start(&self) -> usize {
        self.spans[0].0
    }
}

/// How much shorter `span` is when it ends at its quietest place.
fn quietest(span: &[f32]) -> usize {
    const FRAME: usize = 480;
    let near = &span[span.len().saturating_sub(SEARCH)..];
    let loudness = |at: usize| -> f32 {
        near[at..at + FRAME]
            .iter()
            .map(|sample| sample * sample)
            .sum()
    };
    (0..near.len().saturating_sub(FRAME))
        .step_by(FRAME / 3)
        .min_by(|a, b| loudness(*a).total_cmp(&loudness(*b)))
        .map_or(0, |at| near.len() - at - FRAME / 2)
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
    /// The text before `known`, or all of it.
    pub text: String,
    /// Where the audio that is left to decode starts; `None` when `text` already
    /// covers all of it.
    pub rest: Option<usize>,
    /// Trusted parts of the text.
    pub sentences: usize,
    /// The trusted text that the audio from `rest` on starts with.
    pub known: String,
    /// What the last decode while speaking read after `known`.
    pub heard: String,
}

/// Whether `text` starts like what was `heard`: nearly the same words, and not much
/// less punctuation. Cut off from the speech before it, the model sometimes drops
/// all punctuation and mishears words it had right before.
pub(crate) fn agrees(heard: &str, text: &str) -> bool {
    /// Words, and after how many of them a mark comes.
    fn read(text: &str) -> (Vec<String>, Vec<usize>) {
        let (mut words, mut marks) = (Vec::new(), Vec::new());
        for token in text.split(|c: char| c.is_whitespace() || c == '-') {
            let word = plain(token);
            if !word.is_empty() {
                words.push(word);
            }
            if token.ends_with([',', '.', '?', '!', ';', ':']) {
                marks.push(words.len());
            }
        }
        (words, marks)
    }
    let ((mut heard, heard_marks), (mut text, marks)) = (read(heard), read(text));
    heard.truncate(heard.len().saturating_sub(LOOSE_END));
    let allowed = (heard.len() * 3).div_ceil(20).max(1);
    text.truncate(heard.len() + allowed);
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
    let up_to = |marks: &[usize], words| marks.iter().filter(|at| **at <= words).count();
    row.into_iter().min().is_some_and(|edits| edits <= allowed)
        && 2 * up_to(&marks, text.len()) >= up_to(&heard_marks, heard.len())
}

/// Whether this recording decodes while speaking like this. Pauses come from the
/// incremental VAD, so not with the VAD off.
pub(crate) fn applies(settings: &crate::dictation_context::TranscriptionSettings) -> bool {
    crate::model_runtime::stop_strategy(&settings.model_name)
        == Some(crate::model_runtime::StopStrategy::Overlap)
        && crate::vad::is_enabled(settings.vad_sensitivity)
        && (settings.streaming_pipeline_enabled || settings.incremental_vad_enabled)
}

#[derive(Default)]
pub(crate) struct SentenceDecode {
    id: u64,
    failed: Option<Reason>,
    /// Where in the raw recording `kept` ends.
    taken: usize,
    /// Kept speech so far: a prefix of the final kept audio.
    kept: Vec<f32>,
    /// The trusted text in parts, and where in `kept` each starts.
    parts: Vec<(usize, String)>,
    /// Where in `kept` the trusted text ends.
    cut: usize,
    /// Decodes since `cut`: where in `kept` each ended, and its text from `cut` on.
    open: Vec<(usize, String)>,
}

pub(crate) fn join(a: &str, b: &str) -> String {
    match (a, b) {
        ("", text) | (text, "") => text.to_string(),
        _ => format!("{a} {b}"),
    }
}

/// A word without its case and punctuation.
fn plain(word: &str) -> String {
    word.chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

/// How many words of `later` `earlier` ended after, if both read the same there.
fn place(later: &[&str], earlier: &str) -> Option<usize> {
    let old: Vec<String> = earlier.split_whitespace().map(plain).collect();
    let new: Vec<String> = later.iter().map(|word| plain(word)).collect();
    let same = &old[old.len().saturating_sub(SAME_WORDS)..];
    if same.is_empty() {
        return None;
    }
    let drift = if same.len() < SAME_WORDS { 0 } else { DRIFT };
    (same.len()..=new.len())
        .filter(|&words| {
            words.abs_diff(old.len()) <= drift && new[words - same.len()..words] == *same
        })
        .min_by_key(|&words| words.abs_diff(old.len()))
}

/// `known` continued by `text`, which starts with the same words: the words of
/// `known` with its last one as `text` has it, and what `text` says after them.
pub(crate) fn resume(known: &str, text: &str) -> Option<(String, String)> {
    if known.is_empty() {
        return Some((String::new(), text.to_string()));
    }
    let words: Vec<&str> = text.split_whitespace().collect();
    let at = place(&words, known)?;
    let mut all: Vec<&str> = known.split_whitespace().collect();
    *all.last_mut()? = words[at - 1];
    Some((all.join(" "), words[at..].join(" ")))
}

impl SentenceDecode {
    /// The trusted speech to decode again: where in `kept` it starts, and its text.
    fn known(&self) -> (usize, String) {
        let sentence =
            |index: usize| index == 0 || self.parts[index - 1].1.ends_with(['.', '?', '!']);
        let far = |index: usize, enough: usize| self.cut - self.parts[index].0 >= enough;
        let first = (0..self.parts.len())
            .rev()
            .find(|&index| {
                far(index, LEFT)
                    && (sentence(index) || index == 0 || far(index - 1, LEFT + TO_SENTENCE))
            })
            .unwrap_or(0);
        let text = self.parts[first.min(self.parts.len())..]
            .iter()
            .fold(String::new(), |text, (_, more)| join(&text, more));
        (self.parts.get(first).map_or(self.cut, |part| part.0), text)
    }

    fn text(&self) -> String {
        self.parts
            .iter()
            .fold(String::new(), |text, (_, more)| join(&text, more))
    }

    /// Trust the text only up to `from`.
    fn reopen(&mut self, from: usize) {
        self.parts.retain(|(start, _)| *start < from);
        self.cut = from;
        self.open.clear();
    }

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

    /// The next decode: up to the latest pause, or near the end of the speech if
    /// that goes on without one, once enough was said since the last decode.
    pub fn plan(&self, id: u64, snapshot: &StreamSnapshot) -> Option<Plan> {
        if !self.is_active(id) {
            return None;
        }
        let decoded = self.open.last().map_or(self.cut, |(end, _)| *end);
        let window = decoded - self.known().0;
        let filled = fill_gaps(&snapshot.segments);
        let mut waiting = self.kept.len() - decoded;
        let mut spans = Vec::new();
        let mut best = None;
        for (index, &(start, end)) in filled.iter().enumerate() {
            let start = start.max(self.taken);
            if start >= end {
                continue;
            }
            spans.push((start, end));
            waiting += end - start;
            let (pause, needed) = match snapshot.segments.get(index + 1) {
                Some(next) => (
                    waiting >= ANY_GAP || next.0.saturating_sub(end) >= MIN_PAUSE,
                    MIN_NEW.max(window / SHARE),
                ),
                None => (
                    snapshot.scored_samples.saturating_sub(end) >= QUIET,
                    window / PAUSED_SHARE,
                ),
            };
            if pause && waiting >= needed {
                best = Some(spans.len());
            }
        }
        if let Some(count) = best {
            spans.truncate(count);
            return Some(Plan {
                from: self.taken,
                spans,
                talking: false,
            });
        }
        let until = snapshot.scored_samples.saturating_sub(EDGE_MARGIN);
        let (start, end) = spans.pop()?;
        let over = end.saturating_sub(until);
        if over == 0 || until <= start + SEARCH || waiting - over < TALKING.max(window / SHARE) {
            return None;
        }
        spans.push((start, until));
        Some(Plan {
            from: self.taken,
            spans,
            talking: true,
        })
    }

    /// Add `plan`'s speech, given the raw samples from [`Plan::raw_start`] on, and
    /// return what to decode.
    pub fn take_ready(&mut self, id: u64, plan: &Plan, raw: &[f32]) -> Option<Ready> {
        if !self.is_active(id) || plan.from != self.taken {
            return None;
        }
        let from = plan.raw_start();
        let spans: Option<Vec<&[f32]>> = plan
            .spans
            .iter()
            .map(|(start, end)| raw.get(start - from..end - from))
            .collect();
        let Some(mut spans) = spans else {
            self.fail(id, Reason::BufferReset);
            return None;
        };
        self.taken = plan.spans.last()?.1;
        if plan.talking {
            let last = spans.last_mut()?;
            let less = quietest(last);
            self.taken -= less;
            *last = &last[..last.len() - less];
        }
        for span in spans {
            self.kept.extend_from_slice(span);
        }
        Some(Ready {
            end: self.kept.len(),
            samples: self.kept[self.known().0..].to_vec(),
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
        let (from, known) = self.known();
        let decoded = decoded.trim();
        let open = match resume(&known, decoded) {
            Some((known, open)) => {
                // This decode heard what follows the last known word, so its
                // punctuation and case are the right ones.
                if let Some((last, word)) =
                    self.parts.last_mut().zip(known.split_whitespace().last())
                {
                    let at = last.1.rfind(' ').map_or(0, |space| space + 1);
                    last.1.replace_range(at.., word);
                }
                open
            }
            None if agrees(&known, decoded) => {
                self.reopen(from);
                decoded.to_string()
            }
            // Something is wrong, here or before: the next decode hears more of
            // what was said before.
            None => {
                let back = self.parts.last().map_or(0, |part| part.0);
                return self.reopen(back);
            }
        };
        let words: Vec<&str> = open.split_whitespace().collect();
        // Where this decode places the ends of the earlier ones.
        let mut ends: Vec<(usize, usize)> = Vec::new();
        if end - from >= WHOLE {
            for (end, text) in &self.open {
                // The last word may have been cut in half.
                let at = place(&words, text).or_else(|| {
                    let (before, _) = text.rsplit_once(' ')?;
                    Some(place(&words, before)? + 1)
                });
                let after = ends.last().map_or(0, |(_, words)| *words);
                ends.extend(
                    at.filter(|at| (after + 1..words.len()).contains(at))
                        .map(|at| (*end, at)),
                );
            }
        }
        let later = ends.split_off(ends.partition_point(|(at, _)| end - at >= RIGHT));
        let mut read = 0;
        for (end, at) in ends {
            self.parts.push((self.cut, words[read..at].join(" ")));
            (self.cut, read) = (end, at);
        }
        if read > 0 {
            self.open = later
                .into_iter()
                .map(|(end, at)| (end, words[read..at].join(" ")))
                .collect();
        }
        self.open.push((end, words[read..].join(" ")));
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
                    text: join(&session.text(), text),
                    rest: None,
                    known: String::new(),
                    sentences: session.parts.len(),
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
        let (from, known) = session.known();
        let heard = session.open.pop().map(|(_, text)| text).unwrap_or_default();
        let sentences = session.parts.len();
        session.reopen(from);
        Ok(Finished {
            text: session.text(),
            rest: Some(from),
            known,
            sentences,
            heard,
        })
    }
}

/// Emitted once per recording that decodes like this. `sentences` are the parts
/// trusted before Stop; `decoded_samples` were left for Stop.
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
