//! Decode while speaking (`decodeDuringSpeechEnabled`).
//!
//! FluidAudio cuts audio over 15 s into windows and decodes each from a fresh
//! decoder state. While the user speaks, the live preview tick passes it the
//! speech so far each time that has grown by about one window, and it keeps the
//! windows it decoded. At Stop it decodes the final audio but skips every window
//! whose samples are identical to a kept one, so the text equals the whole-clip
//! decode whatever happened before.
//!
//! The speech so far is the kept (VAD-trimmed) audio, which this module rebuilds
//! from the incremental VAD's segments.
//!
//! State is keyed by recording id, no lock is held across inference, and nothing
//! logs audio or text.

use crate::vad_stream::StreamSnapshot;

/// Up to 240,000 samples FluidAudio decodes in one pass, without windows.
const FIRST: usize = 240_001;
/// About one window's new audio (12.9 s). Another value only changes how much is
/// left to decode at Stop.
const STEP: usize = 206_080;
/// Speech this close to the end of the scored audio may still be re-segmented.
/// `stream_reuse` uses the same margin for whole segments; here it also cuts the
/// open segment, so speech that never pauses is decoded too.
const EDGE_MARGIN: usize = 9_600;
/// The bridge keeps the last 32 windows, and looking up more than that in order
/// would find none of them. Stop decodes any later speech (after 6 minutes).
const MAX_DECODES: usize = 28;

/// Why Stop decoded the whole clip. Content-free; the `outcome` of
/// `pipeline.window_decode_outcome`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Reason {
    /// No session: Stop came before the first preview tick, or it was cancelled.
    Inactive,
    /// Nothing was decoded: kept speech under about 16 s, or no incremental VAD.
    NoWindows,
    DecodeError,
    /// The capture buffer was reset while recording.
    BufferReset,
    /// The final kept audio shares no window with what was decoded.
    AudioMismatch,
    /// Decoding the rest at Stop failed.
    FinalDecodeError,
}

impl Reason {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Inactive => "inactive",
            Self::NoWindows => "no_windows",
            Self::DecodeError => "decode_error",
            Self::BufferReset => "buffer_reset",
            Self::AudioMismatch => "audio_mismatch",
            Self::FinalDecodeError => "final_decode_error",
        }
    }
}

/// The new kept speech needed before the next decode, as raw recording bounds.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Plan {
    index: usize,
    kept_before: usize,
    spans: Vec<(usize, usize)>,
}

impl Plan {
    /// Where to start reading the raw recording; `None` when nothing is missing.
    pub fn raw_start(&self) -> Option<usize> {
        self.spans.first().map(|span| span.0)
    }
}

/// Speech ready to decode: everything kept so far.
pub(crate) struct Ready {
    pub index: usize,
    pub samples: Vec<f32>,
}

#[derive(Default)]
pub(crate) struct WindowDecode {
    id: u64,
    failed: Option<Reason>,
    /// Kept speech so far: a prefix of the final kept audio.
    kept: Vec<f32>,
    /// Raw recording position up to which speech has been moved into `kept`.
    raw_end: usize,
    decodes: usize,
}

impl WindowDecode {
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

    /// The next decode, if the speech that can no longer change is long enough.
    pub fn plan(&self, id: u64, snapshot: &StreamSnapshot) -> Option<Plan> {
        let index = self.decodes;
        if !self.is_active(id) || index >= MAX_DECODES {
            return None;
        }
        let needed = FIRST + index * STEP;
        let settled = snapshot.scored_samples.saturating_sub(EDGE_MARGIN);
        let mut missing = needed.saturating_sub(self.kept.len());
        let mut spans = Vec::new();
        for &(start, end) in &snapshot.segments {
            if missing == 0 {
                break;
            }
            let start = start.max(self.raw_end);
            let end = end.min(settled).min(start + missing);
            if start < end {
                spans.push((start, end));
                missing -= end - start;
            }
        }
        (missing == 0).then_some(Plan {
            index,
            kept_before: self.kept.len(),
            spans,
        })
    }

    /// Add `plan`'s speech, given the raw samples from [`Plan::raw_start`] on, and
    /// return all of it.
    pub fn take_ready(&mut self, id: u64, plan: &Plan, raw: &[f32]) -> Option<Ready> {
        if !self.is_active(id) || plan.index != self.decodes || plan.kept_before != self.kept.len()
        {
            return None;
        }
        if let Some(raw_start) = plan.raw_start() {
            let spans: Option<Vec<&[f32]>> = plan
                .spans
                .iter()
                .map(|(start, end)| raw.get(start - raw_start..end - raw_start))
                .collect();
            let Some(spans) = spans else {
                self.fail(id, Reason::BufferReset);
                return None;
            };
            self.kept
                .reserve_exact(spans.iter().map(|span| span.len()).sum());
            for span in spans {
                self.kept.extend_from_slice(span);
            }
            self.raw_end = plan.spans.last().map_or(self.raw_end, |span| span.1);
        }
        Some(Ready {
            index: plan.index,
            samples: self.kept.clone(),
        })
    }

    /// Record a decode's outcome. Valid even when Stop was pressed meanwhile: Stop
    /// waits for the backend, then takes this session.
    pub fn commit(&mut self, id: u64, index: usize, decoded: Result<(), String>) {
        if !self.is_active(id) || index != self.decodes {
            return;
        }
        match decoded {
            Ok(()) => self.decodes += 1,
            Err(_) => self.fail(id, Reason::DecodeError),
        }
    }

    /// Consume the session at Stop. `Ok` when something was decoded ahead.
    pub fn take_final(&mut self, id: u64) -> Result<(), Reason> {
        if self.id != id || id == 0 {
            return Err(Reason::Inactive);
        }
        let session = std::mem::replace(self, Self::ended(id, Reason::Inactive));
        match session.failed {
            Some(reason) => Err(reason),
            None if session.decodes == 0 => Err(Reason::NoWindows),
            None => Ok(()),
        }
    }
}

/// Emitted once per recording whose setting was on. `windows` were decoded
/// before Stop and used.
pub(crate) fn emit_outcome(recording_id: u64, outcome: &'static str, windows: usize) {
    tracing::info!(
        target: "pipeline",
        event_code = "pipeline.window_decode_outcome",
        recording_id,
        outcome,
        window_count = windows as u64,
        "window decode outcome"
    );
}

#[cfg(test)]
#[path = "window_decode_tests.rs"]
mod tests;
