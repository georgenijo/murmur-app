//! Lets the last word finish when the user stops while still speaking.
//!
//! A stop used to end the audio at once (or 50 ms after a key release), so a
//! stop gesture made during the last word cut it off. Now the audio also runs
//! on until the voice has been quiet for [`QUIET_MS`], for at most [`LIMIT`].
//! A stop made in silence is not delayed. Levels only: nothing is stored or
//! logged except how long the wait was.

use std::time::Duration;

/// The longest a stop waits for the last word.
pub(crate) const LIMIT: Duration = Duration::from_millis(300);
/// How often the newest audio is checked during that wait.
pub(crate) const CHECK_EVERY: Duration = Duration::from_millis(10);
/// Shorter than a pause between words, longer than the closure inside one.
const QUIET_MS: usize = 60;
const FRAME_MS: usize = 10;
/// The room and the voice are both judged from this much recent audio.
const HISTORY_FRAMES: usize = 300;
const MIN_HISTORY_FRAMES: usize = 20;

/// The level above which a 10 ms frame counts as voice for this recording.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct VoiceLevel(f32);

fn frame_len(sample_rate: u32) -> usize {
    (sample_rate as usize * FRAME_MS / 1_000).max(1)
}

fn level(frame: &[f32]) -> f32 {
    (frame.iter().map(|sample| sample * sample).sum::<f32>() / frame.len() as f32).sqrt()
}

/// Judge the voice against the room, so a quiet microphone works as well as a
/// loud one. `None` when there is too little audio, or no contrast in it.
pub(crate) fn voice_level(samples: &[f32], sample_rate: u32) -> Option<VoiceLevel> {
    let frame = frame_len(sample_rate);
    let recent = &samples[samples.len().saturating_sub(frame * HISTORY_FRAMES)..];
    let mut levels: Vec<f32> = recent.chunks_exact(frame).map(level).collect();
    if levels.len() < MIN_HISTORY_FRAMES {
        return None;
    }
    levels.sort_by(f32::total_cmp);
    let room = levels[levels.len() / 10];
    let voice = levels[levels.len() * 9 / 10];
    let threshold = (room * 3.0).max(voice * 0.12);
    (threshold.is_finite() && threshold > 0.0 && voice > threshold).then_some(VoiceLevel(threshold))
}

/// Whether the newest audio still holds voice.
pub(crate) fn still_speaking(samples: &[f32], sample_rate: u32, voice: VoiceLevel) -> bool {
    let frame = frame_len(sample_rate);
    samples[samples.len().saturating_sub(frame * QUIET_MS / FRAME_MS)..]
        .chunks_exact(frame)
        .any(|frame| level(frame) > voice.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    const RATE: u32 = 48_000;

    /// `ms` of a 200 Hz tone at `amplitude`.
    fn tone(ms: usize, amplitude: f32) -> Vec<f32> {
        (0..ms * RATE as usize / 1_000)
            .map(|i| amplitude * (i as f32 * 200.0 * std::f32::consts::TAU / RATE as f32).sin())
            .collect()
    }

    fn speech_then_quiet(quiet_ms: usize, gain: f32) -> Vec<f32> {
        [
            tone(500, 0.003 * gain),
            tone(1_000, 0.05 * gain),
            tone(quiet_ms, 0.003 * gain),
        ]
        .concat()
    }

    #[test]
    fn voice_at_the_stop_is_heard_at_any_microphone_volume() {
        for gain in [0.1, 1.0, 10.0] {
            let audio = speech_then_quiet(0, gain);
            let voice = voice_level(&audio, RATE).expect("speech stands out from the room");
            assert!(still_speaking(&audio, RATE, voice));
        }
    }

    #[test]
    fn a_stop_made_in_silence_does_not_wait() {
        let audio = speech_then_quiet(QUIET_MS + FRAME_MS, 1.0);
        let voice = voice_level(&audio, RATE).unwrap();
        assert!(!still_speaking(&audio, RATE, voice));
        // A gap shorter than the quiet window can be the inside of a word.
        let audio = speech_then_quiet(QUIET_MS - 2 * FRAME_MS, 1.0);
        assert!(still_speaking(&audio, RATE, voice));
    }

    #[test]
    fn silence_steady_noise_and_very_short_audio_never_wait() {
        assert_eq!(voice_level(&[], RATE), None);
        assert_eq!(voice_level(&tone(100, 0.05), RATE), None);
        assert_eq!(voice_level(&vec![0.0; RATE as usize], RATE), None);
        assert_eq!(voice_level(&tone(2_000, 0.05), RATE), None);
        assert_eq!(voice_level(&vec![f32::NAN; RATE as usize], RATE), None);
    }
}
