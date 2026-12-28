//! Safe wrapper around the Swift bridge in `swift/`. See README.md.

use std::ffi::{c_char, c_void, CStr, CString};
use std::path::Path;

#[link(name = "FluidAudioBridge")]
extern "C" {
    fn fluidaudio_bridge_create() -> *mut c_void;
    fn fluidaudio_bridge_destroy(bridge: *mut c_void);
    fn fluidaudio_is_apple_silicon() -> i32;
    fn fluidaudio_initialize_asr(bridge: *mut c_void, model: *const c_char) -> i32;
    fn fluidaudio_is_asr_available(bridge: *mut c_void) -> i32;
    fn fluidaudio_set_vocabulary(bridge: *mut c_void, terms: *const c_char) -> i32;
    fn fluidaudio_transcribe_samples(
        bridge: *mut c_void,
        samples: *const f32,
        sample_count: isize,
        out_text: *mut *mut c_char,
        out_confidence: *mut f32,
        out_processing_time: *mut f64,
    ) -> i32;
    fn fluidaudio_transcribe_file(
        bridge: *mut c_void,
        path: *const c_char,
        out_text: *mut *mut c_char,
        out_confidence: *mut f32,
        out_processing_time: *mut f64,
    ) -> i32;
    fn fluidaudio_decode_ahead(
        bridge: *mut c_void,
        samples: *const f32,
        sample_count: isize,
        first: i32,
    ) -> i32;
    fn fluidaudio_transcribe_decoded_ahead(
        bridge: *mut c_void,
        samples: *const f32,
        sample_count: isize,
        out_reused: *mut isize,
        out_text: *mut *mut c_char,
        out_confidence: *mut f32,
        out_processing_time: *mut f64,
    ) -> i32;
    fn fluidaudio_initialize_diarization(bridge: *mut c_void, threshold: f64) -> i32;
    fn fluidaudio_diarize_file(
        bridge: *mut c_void,
        path: *const c_char,
        context: *mut c_void,
        emit: extern "C" fn(*mut c_void, *const c_char, f32, f32, f32),
    ) -> i32;
    fn fluidaudio_free(pointer: *mut c_void);
}

#[derive(Debug, Clone)]
pub struct AsrResult {
    pub text: String,
    pub confidence: f32,
    /// Seconds.
    pub processing_time: f64,
}

#[derive(Debug, Clone)]
pub struct DiarizationSegment {
    pub speaker_id: String,
    /// Seconds.
    pub start_time: f32,
    /// Seconds.
    pub end_time: f32,
    pub quality_score: f32,
}

/// A FluidAudio speech model.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AsrModel {
    ParakeetV3,
    ParakeetUltra,
}

pub struct FluidAudio {
    bridge: *mut c_void,
}

// SAFETY: the bridge owns only references to FluidAudio managers, each written once
// by its `init_*`. Callers must not run an `init_*` concurrently with another call:
// Murmur holds the backend lock for speech-to-text and diarizes on one thread.
unsafe impl Send for FluidAudio {}
unsafe impl Sync for FluidAudio {}

impl FluidAudio {
    pub fn new() -> Result<Self, String> {
        // SAFETY: no arguments; returns a retained object.
        let bridge = unsafe { fluidaudio_bridge_create() };
        if bridge.is_null() {
            return Err("Failed to create the FluidAudio bridge".to_string());
        }
        Ok(Self { bridge })
    }

    pub fn is_apple_silicon(&self) -> bool {
        // SAFETY: no arguments.
        unsafe { fluidaudio_is_apple_silicon() == 1 }
    }

    /// Download if missing, compile and load the speech model.
    pub fn init_asr(&self, model: AsrModel) -> Result<(), String> {
        let model = match model {
            AsrModel::ParakeetV3 => c"v3",
            AsrModel::ParakeetUltra => c"ultra",
        };
        // SAFETY: `bridge` is live until drop.
        match unsafe { fluidaudio_initialize_asr(self.bridge, model.as_ptr()) } {
            0 => Ok(()),
            _ => Err("Failed to initialize ASR".to_string()),
        }
    }

    /// Words the decoder prefers in every later transcription; empty turns it off.
    /// FluidAudio ignores terms under three letters.
    pub fn set_vocabulary(&self, terms: &[String]) -> Result<(), String> {
        let terms = CString::new(terms.join("\n")).map_err(|_| "Invalid term".to_string())?;
        // SAFETY: `terms` outlives the synchronous call.
        match unsafe { fluidaudio_set_vocabulary(self.bridge, terms.as_ptr()) } {
            0 => Ok(()),
            _ => Err("Failed to set the vocabulary".to_string()),
        }
    }

    pub fn is_asr_available(&self) -> bool {
        // SAFETY: `bridge` is live until drop.
        unsafe { fluidaudio_is_asr_available(self.bridge) == 1 }
    }

    /// Transcribe 16 kHz mono samples.
    pub fn transcribe_samples(&self, samples: &[f32]) -> Result<AsrResult, String> {
        read_result(|text, confidence, processing_time| {
            // SAFETY: `samples` outlives the synchronous call.
            unsafe {
                fluidaudio_transcribe_samples(
                    self.bridge,
                    samples.as_ptr(),
                    samples.len() as isize,
                    text,
                    confidence,
                    processing_time,
                )
            }
        })
    }

    /// [`Self::transcribe_samples`] for an audio file, without holding all of it
    /// in memory.
    pub fn transcribe_file(&self, path: impl AsRef<Path>) -> Result<AsrResult, String> {
        let path = path.as_ref().to_string_lossy().into_owned();
        let path = CString::new(path).map_err(|_| "Invalid path".to_string())?;
        read_result(|text, confidence, processing_time| {
            // SAFETY: `path` outlives the synchronous call.
            unsafe {
                fluidaudio_transcribe_file(
                    self.bridge,
                    path.as_ptr(),
                    text,
                    confidence,
                    processing_time,
                )
            }
        })
    }

    /// Decode the start of a recording that is still growing, for
    /// [`Self::transcribe_decoded_ahead`]. `first` forgets the previous recording.
    /// FluidAudio skips the windows it already decoded, unless a vocabulary is set.
    pub fn decode_ahead(&self, samples: &[f32], first: bool) -> Result<(), String> {
        // SAFETY: `samples` outlives the synchronous call.
        match unsafe {
            fluidaudio_decode_ahead(
                self.bridge,
                samples.as_ptr(),
                samples.len() as isize,
                first.into(),
            )
        } {
            0 => Ok(()),
            _ => Err("Decoding ahead failed".to_string()),
        }
    }

    /// [`Self::transcribe_samples`], skipping the windows [`Self::decode_ahead`]
    /// decoded from identical audio. Returns how many were skipped.
    pub fn transcribe_decoded_ahead(&self, samples: &[f32]) -> Result<(AsrResult, usize), String> {
        let mut reused = 0_isize;
        let result = read_result(|text, confidence, processing_time| {
            // SAFETY: `samples` outlives the synchronous call; the out pointers are valid.
            unsafe {
                fluidaudio_transcribe_decoded_ahead(
                    self.bridge,
                    samples.as_ptr(),
                    samples.len() as isize,
                    &mut reused,
                    text,
                    confidence,
                    processing_time,
                )
            }
        })?;
        Ok((result, reused as usize))
    }

    /// Load the speaker diarization models.
    pub fn init_diarization(&self, threshold: f64) -> Result<(), String> {
        // SAFETY: `bridge` is live until drop.
        match unsafe { fluidaudio_initialize_diarization(self.bridge, threshold) } {
            0 => Ok(()),
            _ => Err("Failed to initialize diarization".to_string()),
        }
    }

    /// Speaker-labelled segments of an audio file.
    pub fn diarize_file(&self, path: impl AsRef<Path>) -> Result<Vec<DiarizationSegment>, String> {
        extern "C" fn push(
            segments: *mut c_void,
            speaker: *const c_char,
            start_time: f32,
            end_time: f32,
            quality_score: f32,
        ) {
            // SAFETY: `segments` is the `Vec` below, used only during the call, and
            // `speaker` is a NUL-terminated string valid for this callback.
            unsafe {
                let segments = &mut *segments.cast::<Vec<DiarizationSegment>>();
                segments.push(DiarizationSegment {
                    speaker_id: CStr::from_ptr(speaker).to_string_lossy().into_owned(),
                    start_time,
                    end_time,
                    quality_score,
                });
            }
        }
        let path = path.as_ref().to_string_lossy().into_owned();
        let path = CString::new(path).map_err(|_| "Invalid path".to_string())?;
        let mut segments: Vec<DiarizationSegment> = Vec::new();
        let context = (&mut segments as *mut Vec<DiarizationSegment>).cast();
        // SAFETY: `path` and `segments` outlive the synchronous call.
        match unsafe { fluidaudio_diarize_file(self.bridge, path.as_ptr(), context, push) } {
            0 => Ok(segments),
            _ => Err("Diarization failed".to_string()),
        }
    }
}

impl Drop for FluidAudio {
    fn drop(&mut self) {
        // SAFETY: balances the retain in `new`; nothing uses `bridge` afterwards.
        unsafe { fluidaudio_bridge_destroy(self.bridge) }
    }
}

fn read_result(
    call: impl FnOnce(*mut *mut c_char, *mut f32, *mut f64) -> i32,
) -> Result<AsrResult, String> {
    let mut text: *mut c_char = std::ptr::null_mut();
    let (mut confidence, mut processing_time) = (0.0_f32, 0.0_f64);
    if call(&mut text, &mut confidence, &mut processing_time) != 0 {
        return Err("Transcription failed".to_string());
    }
    let owned = if text.is_null() {
        String::new()
    } else {
        // SAFETY: a non-null `text` is a NUL-terminated `strdup` allocation we own.
        unsafe {
            let owned = CStr::from_ptr(text).to_string_lossy().into_owned();
            fluidaudio_free(text.cast());
            owned
        }
    };
    Ok(AsrResult {
        text: owned,
        confidence,
        processing_time,
    })
}
