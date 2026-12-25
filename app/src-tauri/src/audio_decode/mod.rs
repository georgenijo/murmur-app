//! Audio file decoding for the "transcribe a file" feature.
//!
//! Decodes WAV/MP3/M4A and audio tracks from MP4/MOV via symphonia, downmixes
//! to mono, and resamples to 16kHz for the same pipeline as live capture.
//!
//! The user can pick any file, and symphonia 0.5 panics, loops or sizes
//! allocations from header fields on some damaged inputs (see
//! `robustness_tests.rs`). Release builds abort on panic, so the
//! macOS app never parses a picked file in its own process: [`decode_file_isolated`]
//! runs this decoder in a sandboxed worker child (`worker`) under a deadline,
//! a memory ceiling and an output cap, and maps every outcome to a
//! [`DecodeFailure`] message a user can read.

use crate::state::WHISPER_SAMPLE_RATE;
use std::fs::File;
use std::path::Path;
use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::DecoderOptions;
use symphonia::core::errors::Error as SymphoniaError;
use symphonia::core::formats::FormatOptions;
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;

#[cfg(target_os = "macos")]
pub(crate) mod worker;

#[cfg(target_os = "macos")]
pub(crate) use worker::{decode_file_isolated, decode_file_to_scratch};

// Non-macOS builds do not ship the sandboxed desktop importer.
#[cfg(not(target_os = "macos"))]
pub(crate) use decode_to_mono_16k as decode_file_isolated;

/// The longest file the importer accepts. Transcribing it already holds about
/// 1 GB of 16 kHz samples, and the cap is counted in output samples so a
/// header that declares a tiny sample rate cannot inflate the output.
pub(crate) const MAX_IMPORT_SECONDS: usize = 4 * 60 * 60;
pub(crate) const MAX_IMPORT_SAMPLES: usize = MAX_IMPORT_SECONDS * WHISPER_SAMPLE_RATE as usize;

/// A decoded file: in memory, or on disk for a long disk-backed import.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) enum Decoded {
    Memory(Vec<f32>),
    Scratch(crate::import_scratch::ScratchPcm),
}

/// Why a file could not be imported. Each variant has one fixed message the UI
/// shows as-is; nothing from the file or the parser reaches the user.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub(crate) enum DecodeFailure {
    NotFound = 1,
    PermissionDenied = 2,
    NotAFile = 3,
    Unreadable = 4,
    Empty = 5,
    UnsupportedFormat = 6,
    NoSupportedAudioTrack = 7,
    Damaged = 8,
    NoDecodableAudio = 9,
    TooLong = 10,
    // Reported by the parent about the worker, never sent by it.
    #[cfg(any(test, target_os = "macos"))]
    WorkerCrashed = 64,
    #[cfg(any(test, target_os = "macos"))]
    TimedOut = 65,
    #[cfg(any(test, target_os = "macos"))]
    TooMuchMemory = 66,
    #[cfg(any(test, target_os = "macos"))]
    WorkerUnavailable = 67,
}

impl DecodeFailure {
    #[cfg(test)]
    pub(crate) const ALL_MESSAGES: &'static [DecodeFailure] = &[
        Self::NotFound,
        Self::PermissionDenied,
        Self::NotAFile,
        Self::Unreadable,
        Self::Empty,
        Self::UnsupportedFormat,
        Self::NoSupportedAudioTrack,
        Self::Damaged,
        Self::NoDecodableAudio,
        Self::TooLong,
        Self::WorkerCrashed,
        Self::TimedOut,
        Self::TooMuchMemory,
        Self::WorkerUnavailable,
    ];

    pub(crate) fn user_message(self) -> &'static str {
        match self {
            Self::NotFound => "The file could not be found. It may have been moved or deleted.",
            Self::PermissionDenied => "Murmur does not have permission to read this file.",
            Self::NotAFile => "This is a folder, not an audio or video file.",
            Self::Unreadable => "The file could not be read.",
            Self::Empty => "The file is empty.",
            Self::UnsupportedFormat => {
                "This file is damaged or not a supported format. Use a WAV, MP3, M4A, MP4, or MOV file."
            }
            Self::NoSupportedAudioTrack => {
                "No supported audio track found. Use a file with PCM, MP3, AAC, or ALAC audio."
            }
            Self::Damaged => "This file is damaged, so its audio could not be read.",
            Self::NoDecodableAudio => "This file contains no audio that could be decoded.",
            Self::TooLong => {
                "This file is longer than 4 hours, the most Murmur can transcribe at once. Split it into shorter files."
            }
            #[cfg(any(test, target_os = "macos"))]
            Self::WorkerCrashed => {
                "Murmur could not read this file. It may be damaged or use an unsupported encoding."
            }
            #[cfg(any(test, target_os = "macos"))]
            Self::TimedOut => {
                "Reading this file took too long, so Murmur stopped. The file may be damaged."
            }
            #[cfg(any(test, target_os = "macos"))]
            Self::TooMuchMemory => {
                "Reading this file needed too much memory, so Murmur stopped. The file may be damaged."
            }
            #[cfg(any(test, target_os = "macos"))]
            Self::WorkerUnavailable => "Murmur could not start reading this file. Try again.",
        }
    }

    /// The failures a worker may report. Worker-level failures are the parent's
    /// to decide, so a worker cannot claim them.
    #[cfg(any(test, target_os = "macos"))]
    pub(crate) fn from_worker_code(code: u8) -> Option<Self> {
        Some(match code {
            1 => Self::NotFound,
            2 => Self::PermissionDenied,
            3 => Self::NotAFile,
            4 => Self::Unreadable,
            5 => Self::Empty,
            6 => Self::UnsupportedFormat,
            7 => Self::NoSupportedAudioTrack,
            8 => Self::Damaged,
            9 => Self::NoDecodableAudio,
            10 => Self::TooLong,
            _ => return None,
        })
    }
}

/// Decode an audio file to 16kHz mono `f32` samples in this process.
///
/// On macOS, only for trusted local files (the internal evaluation corpus).
/// A file the user picked goes through [`decode_file_isolated`].
pub fn decode_to_mono_16k(path: &str) -> Result<Vec<f32>, String> {
    let (file, extension) = open_source(path).map_err(|f| f.user_message().to_string())?;
    decode_file(file, extension.as_deref(), MAX_IMPORT_SAMPLES)
        .map_err(|f| f.user_message().to_string())
}

/// Open `path` for decoding, rejecting what cannot be media before any parser
/// sees it.
pub(crate) fn open_source(path: &str) -> Result<(File, Option<String>), DecodeFailure> {
    let io_failure = |error: std::io::Error| match error.kind() {
        std::io::ErrorKind::NotFound => DecodeFailure::NotFound,
        std::io::ErrorKind::PermissionDenied => DecodeFailure::PermissionDenied,
        _ => DecodeFailure::Unreadable,
    };
    let file = File::open(path).map_err(io_failure)?;
    let metadata = file.metadata().map_err(io_failure)?;
    if metadata.is_dir() {
        return Err(DecodeFailure::NotAFile);
    }
    if !metadata.is_file() {
        return Err(DecodeFailure::Unreadable);
    }
    if metadata.len() == 0 {
        return Err(DecodeFailure::Empty);
    }
    let extension = Path::new(path)
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_owned);
    Ok((file, extension))
}

/// Decode an opened file to at most `max_samples` 16kHz mono samples.
///
/// Supports the formats enabled in the symphonia feature set (WAV, MP3,
/// and MP4/M4A/MOV containers carrying AAC or ALAC). Each decoded packet is
/// downmixed to mono by averaging channels and resampled to
/// [`WHISPER_SAMPLE_RATE`] as it arrives, so memory follows the output rather
/// than the source. Samples are finite and within [-1, 1].
pub(crate) fn decode_file(
    file: File,
    extension: Option<&str>,
    max_samples: usize,
) -> Result<Vec<f32>, DecodeFailure> {
    decode_file_with(file, extension, max_samples, |_| Ok(()))
}

/// [`decode_file`], offering the samples decoded so far to `drain` after every
/// packet. What `drain` leaves in the vector stays part of the result.
pub(crate) fn decode_file_with(
    file: File,
    extension: Option<&str>,
    max_samples: usize,
    mut drain: impl FnMut(&mut Vec<f32>) -> Result<(), DecodeFailure>,
) -> Result<Vec<f32>, DecodeFailure> {
    let mss = MediaSourceStream::new(Box::new(file), Default::default());

    let mut hint = Hint::new();
    if let Some(ext) = extension {
        hint.with_extension(ext);
    }

    let probed = symphonia::default::get_probe()
        .format(
            &hint,
            mss,
            &FormatOptions::default(),
            &MetadataOptions::default(),
        )
        .map_err(|e| match e {
            SymphoniaError::DecodeError(_) | SymphoniaError::LimitError(_) => {
                DecodeFailure::Damaged
            }
            _ => DecodeFailure::UnsupportedFormat,
        })?;
    let mut format = probed.format;

    // The bundled registry contains only audio decoders. Missing sample-rate
    // metadata alone cannot distinguish video from an unknown audio codec.
    let mut selected = None;
    let mut rejected_frame_size = false;
    for track in format.tracks() {
        if !frame_buffer_is_plausible(&track.codec_params) {
            rejected_frame_size = true;
            continue;
        }
        if let Ok(decoder) =
            symphonia::default::get_codecs().make(&track.codec_params, &DecoderOptions::default())
        {
            selected = Some((track.id, decoder));
            break;
        }
    }
    let (track_id, mut decoder) = selected.ok_or(if rejected_frame_size {
        DecodeFailure::Damaged
    } else {
        DecodeFailure::NoSupportedAudioTrack
    })?;

    let mut output = MonoOutput::new(max_samples);
    let mut interleaved: Option<SampleBuffer<f32>> = None;

    loop {
        let packet = match format.next_packet() {
            Ok(p) => p,
            // Clean end-of-stream, or a file truncated mid-packet: keep what decoded.
            Err(SymphoniaError::IoError(e)) if e.kind() == std::io::ErrorKind::UnexpectedEof => {
                break
            }
            Err(SymphoniaError::ResetRequired) => break,
            Err(_) => return Err(DecodeFailure::Damaged),
        };

        if packet.track_id() != track_id {
            continue;
        }

        match decoder.decode(&packet) {
            Ok(decoded) => {
                let frames = decoded.frames();
                let spec = *decoded.spec();
                let channels = spec.channels.count();
                if frames == 0 {
                    continue;
                }
                if channels == 0 || spec.rate == 0 {
                    return Err(DecodeFailure::Damaged);
                }
                // SampleBuffer<f32> handles conversion from any source sample
                // format. It is sized by the frames this packet decoded to,
                // never by a header field, and reused while it is big enough.
                let needed = frames * channels;
                let buffer = match &mut interleaved {
                    Some(buffer) if buffer.capacity() >= needed => buffer,
                    slot => slot.insert(SampleBuffer::<f32>::new(frames as u64, spec)),
                };
                buffer.copy_interleaved_ref(decoded);
                output.push_interleaved(buffer.samples(), channels, spec.rate)?;
                let before = output.samples.len();
                drain(&mut output.samples)?;
                output.drained += before - output.samples.len();
            }
            // A single bad packet is non-fatal; skip it.
            Err(SymphoniaError::DecodeError(_)) => continue,
            Err(_) => return Err(DecodeFailure::Damaged),
        }
    }

    let drained = output.drained;
    let samples = output.finish()?;
    if drained == 0 && samples.is_empty() {
        return Err(DecodeFailure::NoDecodableAudio);
    }
    Ok(samples)
}

/// The most frames one packet may declare. Real codecs use 1024 (AAC), 1152
/// (MP3) or 4096 (ALAC); a WAV packet is 1152.
const MAX_DECLARED_FRAMES_PER_PACKET: u64 = 1 << 16;

/// Symphonia's PCM and ALAC decoders allocate their frame buffer when they are
/// built, sized by header fields: `max_frames_per_packet` (from an MP4 `stsd`
/// entry) and the ALAC magic cookie's frame length. A header declaring four
/// billion frames would allocate 16 GB of zeroed memory, so refuse it first.
fn frame_buffer_is_plausible(params: &symphonia::core::codecs::CodecParameters) -> bool {
    if params
        .max_frames_per_packet
        .is_some_and(|frames| frames > MAX_DECLARED_FRAMES_PER_PACKET)
    {
        return false;
    }
    if params.codec == symphonia::core::codecs::CODEC_TYPE_ALAC {
        if let Some(cookie) = params.extra_data.as_deref().and_then(|c| c.get(..4)) {
            let frame_length = u32::from_be_bytes([cookie[0], cookie[1], cookie[2], cookie[3]]);
            if u64::from(frame_length) > MAX_DECLARED_FRAMES_PER_PACKET {
                return false;
            }
        }
    }
    true
}

/// Accumulates downmixed, resampled 16 kHz output under a sample cap.
struct MonoOutput {
    samples: Vec<f32>,
    /// Samples already taken out of `samples`; they count against the cap.
    drained: usize,
    max_samples: usize,
    resampler: Option<StreamingResampler>,
}

impl MonoOutput {
    fn new(max_samples: usize) -> Self {
        Self {
            samples: Vec::new(),
            drained: 0,
            max_samples,
            resampler: None,
        }
    }

    fn push_interleaved(
        &mut self,
        interleaved: &[f32],
        channels: usize,
        rate: u32,
    ) -> Result<(), DecodeFailure> {
        // A rate change mid-stream (concatenated MP3s) resamples each run at
        // its own rate instead of stretching earlier audio.
        if self.resampler.as_ref().is_some_and(|r| r.from_rate != rate) {
            let finished = self.resampler.take().expect("checked above");
            finished.finish(&mut self.samples, self.max_samples);
        }
        let resampler = self
            .resampler
            .get_or_insert_with(|| StreamingResampler::new(rate, WHISPER_SAMPLE_RATE));
        // Feed mono samples straight into the resampler. Only this packet's
        // interleaved conversion buffer is needed, even for multichannel audio.
        if channels == 1 {
            resampler.push(
                interleaved.iter().copied().map(finite_sample),
                &mut self.samples,
                self.max_samples,
            );
        } else {
            resampler.push(
                interleaved
                    .chunks_exact(channels)
                    .map(|frame| finite_sample(frame.iter().sum::<f32>() / channels as f32)),
                &mut self.samples,
                self.max_samples,
            );
        }
        if self.drained + self.samples.len() > self.max_samples {
            return Err(DecodeFailure::TooLong);
        }
        Ok(())
    }

    fn finish(mut self) -> Result<Vec<f32>, DecodeFailure> {
        if let Some(resampler) = self.resampler.take() {
            resampler.finish(&mut self.samples, self.max_samples);
        }
        if self.drained + self.samples.len() > self.max_samples {
            return Err(DecodeFailure::TooLong);
        }
        Ok(self.samples)
    }
}

/// Float PCM can carry NaN, infinity or wild magnitudes; Whisper and VAD get
/// finite samples within [-1, 1].
fn finite_sample(sample: f32) -> f32 {
    if sample.is_finite() {
        sample.clamp(-1.0, 1.0)
    } else {
        0.0
    }
}

/// Produces exactly what [`crate::audio::resample`] produces for the whole
/// input, one chunk at a time, holding only the source samples it still needs.
/// Output stops one sample past `limit`, so one packet at a tiny declared
/// rate cannot upsample into an unbounded buffer before the caller checks.
struct StreamingResampler {
    from_rate: u32,
    mode: ResampleMode,
    /// Source samples seen so far.
    consumed: usize,
    /// Output samples produced so far.
    produced: usize,
    /// Integer step: the sample at the last step boundary, not yet confirmed.
    held: Option<f32>,
    /// Linear: source samples from global index `window_start` on.
    window: std::collections::VecDeque<f32>,
    window_start: usize,
}

enum ResampleMode {
    Copy,
    Step(usize),
    Linear(f64),
}

impl StreamingResampler {
    fn new(from_rate: u32, to_rate: u32) -> Self {
        let mode = if from_rate == to_rate {
            ResampleMode::Copy
        } else if from_rate > to_rate && from_rate.is_multiple_of(to_rate) {
            ResampleMode::Step((from_rate / to_rate) as usize)
        } else {
            ResampleMode::Linear(from_rate as f64 / to_rate as f64)
        };
        Self {
            from_rate,
            mode,
            consumed: 0,
            produced: 0,
            held: None,
            window: std::collections::VecDeque::new(),
            window_start: 0,
        }
    }

    fn push(
        &mut self,
        input: impl ExactSizeIterator<Item = f32>,
        out: &mut Vec<f32>,
        limit: usize,
    ) {
        let input_len = input.len();
        let room = limit.saturating_add(1).saturating_sub(out.len());
        match self.mode {
            ResampleMode::Copy => out.extend(input.take(room)),
            ResampleMode::Step(step) => {
                // The batch version keeps index k*step only when (k+1)*step
                // samples exist, so a kept sample is confirmed one step later.
                for (offset, sample) in input.enumerate() {
                    let index = self.consumed + offset;
                    if index.is_multiple_of(step) {
                        self.held = Some(sample);
                    }
                    if (index + 1).is_multiple_of(step) {
                        if let Some(sample) = self.held.take() {
                            if out.len() > limit {
                                break;
                            }
                            out.push(sample);
                        }
                    }
                }
            }
            ResampleMode::Linear(ratio) => {
                self.window.extend(input);
                let available = self.consumed + input_len;
                let confirmed = (available as f64 / ratio) as usize;
                // A downsampled point can have both source samples before the
                // batch length includes it. Do not count it against the cap yet.
                while self.produced < confirmed {
                    let source = self.produced as f64 * ratio;
                    let index = source as usize;
                    if index + 1 >= available || out.len() > limit {
                        break;
                    }
                    let fraction = source - index as f64;
                    let a = self.window[index - self.window_start];
                    let b = self.window[index + 1 - self.window_start];
                    out.push(a * (1.0 - fraction as f32) + b * fraction as f32);
                    self.produced += 1;
                }
                let needed = (self.produced as f64 * ratio) as usize;
                while self.window_start < needed.min(available.saturating_sub(1)) {
                    self.window.pop_front();
                    self.window_start += 1;
                }
            }
        }
        self.consumed += input_len;
    }

    fn finish(mut self, out: &mut Vec<f32>, limit: usize) {
        let ResampleMode::Linear(ratio) = self.mode else {
            return;
        };
        // The batch length, then the tail the batch fills from the last sample.
        let total = (self.consumed as f64 / ratio) as usize;
        while self.produced < total && out.len() <= limit {
            let index = (self.produced as f64 * ratio) as usize;
            let sample = index
                .checked_sub(self.window_start)
                .and_then(|i| self.window.get(i).copied())
                .unwrap_or_default();
            out.push(sample);
            self.produced += 1;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Write a minimal 16-bit PCM WAV to a temp path and return the path.
    fn write_wav(
        samples_per_channel: &[i16],
        channels: u16,
        sample_rate: u32,
    ) -> std::path::PathBuf {
        let dir = std::env::temp_dir();
        let path = dir.join(format!(
            "murmur_decode_test_{}_{}.wav",
            std::process::id(),
            samples_per_channel.len()
        ));
        let spec = hound::WavSpec {
            channels,
            sample_rate,
            bits_per_sample: 16,
            sample_format: hound::SampleFormat::Int,
        };
        let mut writer = hound::WavWriter::create(&path, spec).unwrap();
        for &s in samples_per_channel {
            writer.write_sample(s).unwrap();
        }
        writer.finalize().unwrap();
        path
    }

    #[test]
    fn decodes_mono_16k_wav_unchanged_length() {
        // 16000 mono samples @ 16kHz -> ~1s, no resample, no downmix.
        let samples = vec![1000i16; 16_000];
        let path = write_wav(&samples, 1, 16_000);
        let out = decode_to_mono_16k(path.to_str().unwrap()).unwrap();
        let _ = std::fs::remove_file(&path);
        // Length preserved (allow tiny rounding slack, though none expected here).
        assert!(
            (out.len() as i64 - 16_000).abs() <= 1,
            "got {} samples",
            out.len()
        );
    }

    #[test]
    fn downmixes_stereo_and_resamples_to_16k() {
        // 1s of stereo @ 32kHz -> expect ~16000 mono samples after resample.
        let frames = 32_000;
        let mut interleaved = Vec::with_capacity(frames * 2);
        for _ in 0..frames {
            interleaved.push(2000i16); // L
            interleaved.push(0i16); // R  (avg -> 1000)
        }
        let path = write_wav(&interleaved, 2, 32_000);
        let out = decode_to_mono_16k(path.to_str().unwrap()).unwrap();
        let _ = std::fs::remove_file(&path);
        // 32kHz -> 16kHz halves the sample count.
        assert!(
            (out.len() as i64 - 16_000).abs() <= 2,
            "got {} samples",
            out.len()
        );
        // Channel average of 2000 and 0 ≈ 1000/32768 ≈ 0.0305.
        let mid = out[out.len() / 2];
        assert!((mid - 0.0305).abs() < 0.01, "got {mid}");
    }

    #[test]
    fn downmixes_stereo_across_packet_boundaries_before_resampling() {
        let frame_count = 10_003;
        let stereo: Vec<i16> = (0..frame_count)
            .flat_map(|frame| [frame as i16, -(frame as i16) / 2])
            .collect();
        let path = write_wav(&stereo, 2, 32_000);
        let output = decode_to_mono_16k(path.to_str().unwrap()).unwrap();
        let _ = std::fs::remove_file(&path);
        assert_eq!(output.len(), frame_count / 2);
        for (frame, sample) in output.iter().enumerate() {
            let left = f32::from(stereo[4 * frame]) / 32768.0;
            let right = f32::from(stereo[4 * frame + 1]) / 32768.0;
            assert_eq!(*sample, (left + right) / 2.0);
        }
    }

    #[test]
    fn errors_on_missing_file() {
        let err = decode_to_mono_16k("/nonexistent/murmur/file.wav").unwrap_err();
        assert_eq!(err, DecodeFailure::NotFound.user_message());
    }

    fn fixture(name: &str) -> String {
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests/fixtures/audio_decode")
            .join(name)
            .to_string_lossy()
            .into_owned()
    }

    fn assert_decodes_fixture(name: &str) {
        let out = decode_to_mono_16k(&fixture(name)).unwrap();
        assert!(
            (3_000..=6_000).contains(&out.len()),
            "{name} decoded to {} samples",
            out.len()
        );
    }

    #[test]
    fn decodes_aac_from_video_first_mp4() {
        assert_decodes_fixture("video-first-aac.mp4");
    }

    #[test]
    fn decodes_aac_from_video_first_mov() {
        assert_decodes_fixture("video-first-aac.mov");
    }

    #[test]
    fn skips_unsupported_audio_track_for_later_supported_track() {
        assert_decodes_fixture("unsupported-first-aac-second.mp4");
    }

    #[test]
    fn rejects_video_without_audio() {
        let err = decode_to_mono_16k(&fixture("video-only.mp4")).unwrap_err();
        assert!(err.starts_with("No supported audio track found."));
    }

    #[test]
    fn rejects_unsupported_audio_codec() {
        let err = decode_to_mono_16k(&fixture("unsupported-opus.mp4")).unwrap_err();
        assert_eq!(
            err,
            "No supported audio track found. Use a file with PCM, MP3, AAC, or ALAC audio."
        );
    }

    #[test]
    fn unknown_audio_sample_entry_does_not_claim_the_file_has_no_audio() {
        let err = decode_to_mono_16k(&fixture("unsupported-ac3.mp4")).unwrap_err();
        assert_eq!(
            err,
            "No supported audio track found. Use a file with PCM, MP3, AAC, or ALAC audio."
        );
    }

    fn decode_path(path: &Path, max_samples: usize) -> Result<Vec<f32>, DecodeFailure> {
        let (file, extension) = open_source(path.to_str().unwrap())?;
        decode_file(file, extension.as_deref(), max_samples)
    }

    #[test]
    fn rejects_a_directory_an_empty_file_and_a_missing_file_by_name() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(
            decode_path(dir.path(), MAX_IMPORT_SAMPLES),
            Err(DecodeFailure::NotAFile)
        );
        let empty = dir.path().join("empty.wav");
        std::fs::write(&empty, b"").unwrap();
        assert_eq!(
            decode_path(&empty, MAX_IMPORT_SAMPLES),
            Err(DecodeFailure::Empty)
        );
        assert_eq!(
            decode_path(&dir.path().join("gone.mp3"), MAX_IMPORT_SAMPLES),
            Err(DecodeFailure::NotFound)
        );
    }

    #[test]
    fn non_finite_float_samples_become_silence_and_loud_ones_are_clipped() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("float.wav");
        let spec = hound::WavSpec {
            channels: 1,
            sample_rate: 16_000,
            bits_per_sample: 32,
            sample_format: hound::SampleFormat::Float,
        };
        let mut writer = hound::WavWriter::create(&path, spec).unwrap();
        for sample in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY, 7.5, -0.25] {
            writer.write_sample(sample).unwrap();
        }
        writer.finalize().unwrap();
        let out = decode_path(&path, MAX_IMPORT_SAMPLES).unwrap();
        assert_eq!(out, vec![0.0, 0.0, 0.0, 1.0, -0.25]);
    }

    #[test]
    fn output_past_the_cap_is_refused_as_too_long() {
        // `write_wav` names files by length: keep this one distinct.
        let samples = vec![1000i16; 12_000];
        let path = write_wav(&samples, 1, 16_000);
        let result = decode_path(&path, 6_000);
        let fits = decode_path(&path, 12_000);
        let _ = std::fs::remove_file(&path);
        assert_eq!(result, Err(DecodeFailure::TooLong));
        assert_eq!(fits.unwrap().len(), 12_000);
    }

    #[test]
    fn linear_downsampling_accepts_exactly_the_capped_output_length() {
        // At this ratio 11 source samples are enough to interpolate two
        // points, but the batch output length floors to just one.
        let path = write_wav(&[1000; 11], 1, 100_000);
        let fits = decode_path(&path, 1);
        let over = decode_path(&path, 0);
        let _ = std::fs::remove_file(&path);
        assert_eq!(fits.unwrap(), vec![1000.0 / 32768.0]);
        assert_eq!(over, Err(DecodeFailure::TooLong));
    }

    #[cfg(target_os = "macos")]
    /// A 2-second WAV that declares 1 Hz would upsample 16 000-fold. The cap
    /// is counted in output samples, so the decode stops at the cap and never
    /// allocates in proportion to the declared rate.
    #[test]
    fn a_tiny_declared_sample_rate_cannot_inflate_the_output() {
        let samples = vec![1000i16; 32_000];
        let path = write_wav(&samples, 1, 1);
        let (result, report) = crate::alloc_watch::watch(|| decode_path(&path, 160_000));
        let _ = std::fs::remove_file(&path);
        assert_eq!(result, Err(DecodeFailure::TooLong));
        assert!(report.largest_request > 0, "allocator hook did not fire");
        assert!(
            report.largest_request < 4 << 20,
            "largest request {} bytes",
            report.largest_request
        );
    }

    #[test]
    fn streaming_resampler_matches_the_batch_resampler_exactly() {
        let mut state = 0x2545_f491_4f6c_dd1du64;
        let mut next = move || {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            state
        };
        for rate in [
            16_000, 48_000, 32_000, 96_000, 44_100, 22_050, 11_025, 8_000, 12_345, 1,
        ] {
            for _ in 0..12 {
                let len = (next() % 3_000) as usize;
                let input: Vec<f32> = (0..len)
                    .map(|_| (next() % 2_000) as f32 / 1_000.0 - 1.0)
                    .collect();
                let expected = crate::audio::resample(&input, rate, WHISPER_SAMPLE_RATE);
                let mut resampler = StreamingResampler::new(rate, WHISPER_SAMPLE_RATE);
                let mut out = Vec::new();
                let mut at = 0;
                while at < len {
                    let chunk = 1 + (next() % 700) as usize;
                    let end = (at + chunk).min(len);
                    resampler.push(input[at..end].iter().copied(), &mut out, usize::MAX);
                    at = end;
                }
                resampler.finish(&mut out, usize::MAX);
                assert_eq!(out, expected, "rate {rate}, len {len}");
            }
        }
    }

    #[test]
    fn every_failure_message_is_a_plain_sentence() {
        for failure in DecodeFailure::ALL_MESSAGES {
            let message = failure.user_message();
            assert!(message.ends_with('.'), "{failure:?}: {message}");
            assert!(message.chars().next().unwrap().is_uppercase(), "{message}");
            for jargon in ["symphonia", "malformed", "stream", "error", "panic", "os "] {
                assert!(
                    !message.to_lowercase().contains(jargon),
                    "{failure:?}: {message}"
                );
            }
            if (*failure as u8) < 64 {
                assert_eq!(
                    DecodeFailure::from_worker_code(*failure as u8),
                    Some(*failure)
                );
            } else {
                assert_eq!(DecodeFailure::from_worker_code(*failure as u8), None);
            }
        }
    }

    #[cfg(not(target_os = "macos"))]
    #[test]
    fn file_import_fallback_decodes_in_process() {
        let path = write_wav(&[1000; 31], 1, 16_000);
        let decoded = decode_file_isolated(path.to_str().unwrap());
        let _ = std::fs::remove_file(&path);
        assert_eq!(decoded.unwrap(), vec![1000.0 / 32768.0; 31]);
        assert_eq!(
            decode_file_isolated("/nonexistent/murmur/file.wav"),
            Err(DecodeFailure::NotFound.user_message().into())
        );
    }
}

#[cfg(all(test, target_os = "macos"))]
mod robustness_tests;
