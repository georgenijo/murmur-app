//! Decode finished windows while speaking (`decodeDuringSpeechEnabled`).
//!
//! FluidAudio cuts audio over 15 s into fixed windows of about 14.9 s, one every
//! 12.9 s, and decodes each from a fresh decoder state. A window that later
//! audio follows therefore decodes to the same tokens whether or not that audio
//! exists yet. While the user speaks, the live preview tick decodes one such
//! window at a time; Stop decodes only the rest and FluidAudio's own merge joins
//! them, so the text equals the whole-clip decode.
//!
//! Windows are cut from the kept (VAD-trimmed) speech, which this module rebuilds
//! from the incremental VAD's segments. Nothing here is trusted at Stop: the
//! decoded windows are used only when every sample they cover is bit-identical
//! to the final kept audio. Otherwise the unchanged whole-clip decode runs.
//!
//! State is keyed by recording id, no lock is held across inference, and nothing
//! logs audio or text.

use crate::transcriber::WindowTokens;
use crate::vad_stream::StreamSnapshot;

/// FluidAudio's window layout in 16 kHz samples. The Swift bridge derives its own
/// and refuses a window of any other length, so a mismatch can only fall back.
const WINDOW: usize = 238_080;
const STRIDE: usize = 206_080;
/// Every window but the first starts with this much of the previous one.
const CONTEXT: usize = 1_280;
/// Up to here FluidAudio decodes the clip in one pass, without windows.
const SINGLE_PASS_MAX: usize = 240_000;
/// Speech this close to the end of the scored audio may still be re-segmented.
/// `stream_reuse` uses the same margin for whole segments; here it also cuts the
/// open segment, so speech that never pauses is decoded too.
const EDGE_MARGIN: usize = 9_600;
/// Bounds the kept copy to about 53 MB (13.8 min of speech). Stop decodes any
/// later windows, as it does today.
const MAX_WINDOWS: usize = 64;

/// Why Stop decoded the whole clip. Content-free; the `outcome` of
/// `pipeline.window_decode_outcome`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Reason {
    /// No session: Stop came before the first preview tick, or it was cancelled.
    Inactive,
    /// No window was finished: kept speech under about 16 s, or no incremental VAD.
    NoWindows,
    DecodeError,
    /// The capture buffer was reset while recording.
    BufferReset,
    /// The final kept audio differs from what was decoded.
    AudioMismatch,
    /// Decoding the remaining windows at Stop failed.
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

fn window_end(index: usize) -> usize {
    index * STRIDE + WINDOW
}

/// The new kept speech needed to complete one window, as raw recording bounds.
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

/// One window ready to decode, including its left context.
pub(crate) struct Window {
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
    decoded: Vec<WindowTokens>,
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

    /// The next window, if the speech that can no longer change reaches past its
    /// end. (Exactly at its end it could still be the clip's last window, which
    /// FluidAudio decodes differently.)
    pub fn plan(&self, id: u64, snapshot: &StreamSnapshot) -> Option<Plan> {
        let index = self.decoded.len();
        if !self.is_active(id) || index >= MAX_WINDOWS {
            return None;
        }
        let needed = window_end(index).max(SINGLE_PASS_MAX) + 1;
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
    /// return the window it completes.
    pub fn take_window(&mut self, id: u64, plan: &Plan, raw: &[f32]) -> Option<Window> {
        if !self.is_active(id)
            || plan.index != self.decoded.len()
            || plan.kept_before != self.kept.len()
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
        let start = plan.index * STRIDE - if plan.index > 0 { CONTEXT } else { 0 };
        Some(Window {
            index: plan.index,
            samples: self.kept.get(start..window_end(plan.index))?.to_vec(),
        })
    }

    /// Record a window's decode. Valid even when Stop was pressed meanwhile: Stop
    /// waits for the backend, then takes this session.
    pub fn commit(&mut self, id: u64, index: usize, decoded: Result<WindowTokens, String>) {
        if !self.is_active(id) || index != self.decoded.len() {
            return;
        }
        match decoded {
            Ok(tokens) => self.decoded.push(tokens),
            Err(_) => self.fail(id, Reason::DecodeError),
        }
    }

    /// Consume the session at Stop. Returns the decoded windows only when the
    /// final kept audio starts with exactly the samples they were decoded from.
    pub fn take_final(&mut self, id: u64, kept: &[f32]) -> Result<Vec<WindowTokens>, Reason> {
        if self.id != id || id == 0 {
            return Err(Reason::Inactive);
        }
        let session = std::mem::replace(self, Self::ended(id, Reason::Inactive));
        if let Some(reason) = session.failed {
            return Err(reason);
        }
        if session.decoded.is_empty() {
            return Err(Reason::NoWindows);
        }
        let covered = window_end(session.decoded.len() - 1);
        if kept.len() <= covered.max(SINGLE_PASS_MAX)
            || !bits_equal(&kept[..covered], &session.kept[..covered])
        {
            return Err(Reason::AudioMismatch);
        }
        Ok(session.decoded)
    }
}

/// Compares every bit of every sample.
fn bits_equal(a: &[f32], b: &[f32]) -> bool {
    a.len() == b.len()
        && a.chunks(4_096).zip(b.chunks(4_096)).all(|(a, b)| {
            a.iter()
                .zip(b)
                .fold(0, |diff, (a, b)| diff | (a.to_bits() ^ b.to_bits()))
                == 0
        })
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
