#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
pub mod cohere;
#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
pub mod coreml;
pub mod parakeet;
pub mod whisper;

#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
pub use cohere::CohereBackend;
#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
pub use coreml::CoreMlBackend;
pub use parakeet::ParakeetBackend;
pub use whisper::WhisperBackend;

use hound::{SampleFormat, WavReader};
use std::io::Cursor;
use std::path::PathBuf;

/// Stable settings value for FluidAudio's Parakeet v3 Core ML backend.
/// Kept outside the macOS-only module so unsupported targets can reject a
/// persisted selection without compiling or linking FluidAudio.
pub const COREML_MODEL_NAME: &str = "parakeet-tdt-0.6b-v3-coreml";

/// Parakeet Ultra: the same architecture and languages as v3, with fewer errors.
pub const COREML_ULTRA_MODEL_NAME: &str = "parakeet-ultra-coreml";

/// Cohere Transcribe 2, which runs in the bundled speech helper.
pub const COHERE_MODEL_NAME: &str = "cohere-transcribe-2";

pub fn is_coreml_model(model_name: &str) -> bool {
    matches!(model_name, COREML_MODEL_NAME | COREML_ULTRA_MODEL_NAME)
}

/// Whether the words so far can be shown while this model's dictation records.
pub fn supports_live_words(model_name: &str) -> bool {
    model_name == COHERE_MODEL_NAME
        || is_coreml_model(model_name)
        || whisper::supports_live_preview(model_name)
}

/// Sample rate required by transcription models (16kHz).
pub const WHISPER_SAMPLE_RATE: u32 = 16000;

/// Content-free ownership attached to display-only Core ML diagnostics.
#[derive(Clone, Copy)]
pub enum PreviewPass {
    Dictation(u64),
    SyntheticDiagnostic,
}

impl PreviewPass {
    pub fn recording_id(self) -> Option<u64> {
        match self {
            Self::Dictation(id) => Some(id),
            _ => None,
        }
    }
}

/// Abstraction over transcription engines (whisper, etc.)
pub trait TranscriptionBackend: Send + Sync {
    /// Human-readable backend name (e.g., "whisper")
    fn name(&self) -> &str;

    /// Load model by name. Called lazily on first transcription.
    fn load_model(&mut self, model_name: &str) -> Result<(), String>;

    /// Whether `model_name` is already initialized in this backend.
    fn is_model_loaded(&self, model_name: &str) -> bool;

    /// Run inference on 16kHz mono f32 samples. If `smart_punctuation` is false, punctuation is stripped from the returned text.
    fn transcribe(
        &mut self,
        samples: &[f32],
        language: &str,
        initial_prompt: Option<&str>,
        smart_punctuation: bool,
    ) -> Result<String, String>;

    /// Transcribe a 16 kHz mono WAV of `sample_count` samples without holding it
    /// in memory. Only Core ML can; the others take samples.
    fn transcribe_wav_file(
        &mut self,
        _path: &std::path::Path,
        _sample_count: usize,
        _smart_punctuation: bool,
    ) -> Result<String, String> {
        Err("This backend does not read files".to_string())
    }

    /// Display-only inference. Backends may lower expected empty-output diagnostics.
    fn transcribe_preview(
        &mut self,
        samples: &[f32],
        language: &str,
        initial_prompt: Option<&str>,
        smart_punctuation: bool,
        _pass: PreviewPass,
    ) -> Result<String, String> {
        self.transcribe(samples, language, initial_prompt, smart_punctuation)
    }

    /// Words later decodes should prefer; empty clears them. Core ML only.
    fn set_vocabulary(&mut self, _terms: &[String]) {}

    /// Decode the start of a recording that is still growing (`window_decode`).
    /// `first` forgets the previous recording. Core ML only.
    fn decode_ahead(&mut self, _samples: &[f32], _first: bool) -> Result<(), String> {
        Err("decoding ahead is not supported by this backend".to_string())
    }

    /// [`Self::transcribe`], skipping what [`Self::decode_ahead`] already decoded
    /// from identical audio. Returns how many windows that was. Core ML only.
    fn transcribe_decoded_ahead(
        &mut self,
        _samples: &[f32],
        _smart_punctuation: bool,
    ) -> Result<(String, usize), String> {
        Err("decoding ahead is not supported by this backend".to_string())
    }

    /// Count tokens in text using the model's tokenizer. Returns None if model not loaded.
    fn token_count(&self, text: &str) -> Option<usize>;

    /// Check if any model file exists in search paths.
    fn model_exists(&self) -> bool;

    /// Get the directory where models are stored (for downloads).
    fn models_dir(&self) -> Result<PathBuf, String>;

    /// Release transient decoder scratch buffers while keeping model weights
    /// warm. Backends whose working state is expensive (e.g. Whisper KV-cache /
    /// scratch tensors) drop it here and recreate it lazily on the next decode.
    fn release_working_state(&mut self) {}

    /// Reset loaded model so next transcription triggers a reload.
    fn reset(&mut self);
}

/// Parse WAV audio bytes and convert to f32 samples for transcription.
pub fn parse_wav_to_samples(wav_bytes: &[u8]) -> Result<Vec<f32>, String> {
    let cursor = Cursor::new(wav_bytes);
    let reader = WavReader::new(cursor).map_err(|e| format!("Failed to parse WAV: {}", e))?;

    let spec = reader.spec();

    if spec.sample_rate != WHISPER_SAMPLE_RATE {
        return Err(format!(
            "Expected {}Hz sample rate, got {}",
            WHISPER_SAMPLE_RATE, spec.sample_rate
        ));
    }
    if spec.channels != 1 {
        return Err(format!(
            "Expected mono audio, got {} channels",
            spec.channels
        ));
    }
    if spec.sample_format != SampleFormat::Int || spec.bits_per_sample != 16 {
        return Err(format!(
            "Expected 16-bit integer PCM, got {:?} with {} bits per sample",
            spec.sample_format, spec.bits_per_sample
        ));
    }

    let sample_count = reader.len() as usize;
    let data_offset = reader.into_inner().position() as usize;
    let byte_len = sample_count
        .checked_mul(2)
        .ok_or_else(|| "Failed to decode WAV samples: sample count overflow".to_string())?;
    let pcm_bytes = wav_bytes
        .get(data_offset..data_offset.saturating_add(byte_len))
        .ok_or_else(|| "Failed to decode WAV samples: unexpected end of file".to_string())?;

    let mut samples = Vec::with_capacity(sample_count);
    const SCALE: f32 = i16::MAX as f32;
    for chunk in pcm_bytes.chunks_exact(2) {
        let raw = i16::from_le_bytes([chunk[0], chunk[1]]);
        samples.push(raw as f32 / SCALE);
    }

    Ok(samples)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Build a minimal valid 16kHz mono 16-bit PCM WAV in memory.
    fn make_test_wav(samples: &[i16]) -> Vec<u8> {
        let num_samples = samples.len() as u32;
        let data_size = num_samples * 2;
        let file_size = 36 + data_size;

        let mut buf = Vec::with_capacity(file_size as usize + 8);
        buf.extend_from_slice(b"RIFF");
        buf.extend_from_slice(&file_size.to_le_bytes());
        buf.extend_from_slice(b"WAVE");
        buf.extend_from_slice(b"fmt ");
        buf.extend_from_slice(&16u32.to_le_bytes());
        buf.extend_from_slice(&1u16.to_le_bytes()); // PCM
        buf.extend_from_slice(&1u16.to_le_bytes()); // mono
        buf.extend_from_slice(&16000u32.to_le_bytes()); // sample rate
        buf.extend_from_slice(&32000u32.to_le_bytes()); // byte rate
        buf.extend_from_slice(&2u16.to_le_bytes()); // block align
        buf.extend_from_slice(&16u16.to_le_bytes()); // bits per sample
        buf.extend_from_slice(b"data");
        buf.extend_from_slice(&data_size.to_le_bytes());
        for &s in samples {
            buf.extend_from_slice(&s.to_le_bytes());
        }
        buf
    }

    #[test]
    fn parse_wav_silence() {
        let wav = make_test_wav(&[0i16; 160]);
        let samples = parse_wav_to_samples(&wav).unwrap();
        assert_eq!(samples.len(), 160);
        assert!(samples.iter().all(|&s| s == 0.0));
    }

    #[test]
    fn parse_wav_normalization() {
        let wav = make_test_wav(&[i16::MAX, i16::MIN]);
        let samples = parse_wav_to_samples(&wav).unwrap();
        assert_eq!(samples.len(), 2);
        assert!((samples[0] - 1.0).abs() < 1e-4);
        assert!((samples[1] - (-1.0)).abs() < 0.001);
    }

    #[test]
    fn parse_wav_rejects_wrong_sample_rate() {
        let mut wav = make_test_wav(&[0i16; 10]);
        wav[24..28].copy_from_slice(&44100u32.to_le_bytes());
        wav[28..32].copy_from_slice(&88200u32.to_le_bytes());
        let result = parse_wav_to_samples(&wav);
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("16000"));
    }

    #[test]
    fn parse_wav_rejects_stereo() {
        let mut wav = make_test_wav(&[0i16; 10]);
        // Update channels, block_align, and byte_rate for a consistent stereo header
        wav[22..24].copy_from_slice(&2u16.to_le_bytes()); // channels = 2
        wav[28..32].copy_from_slice(&64000u32.to_le_bytes()); // byte_rate = 16000 * 2 * 2
        wav[32..34].copy_from_slice(&4u16.to_le_bytes()); // block_align = 2 * 2
        let result = parse_wav_to_samples(&wav);
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("mono"));
    }

    #[test]
    fn parse_wav_rejects_garbage() {
        let result = parse_wav_to_samples(b"not a wav file");
        assert!(result.is_err());
    }
}
