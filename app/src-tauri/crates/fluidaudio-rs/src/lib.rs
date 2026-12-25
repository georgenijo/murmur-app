//! Safe wrapper around the Swift bridge in `swift/`. See README.md.

use std::ffi::{c_char, c_void, CStr, CString};
use std::path::Path;

#[link(name = "FluidAudioBridge")]
extern "C" {
    fn fluidaudio_bridge_create() -> *mut c_void;
    fn fluidaudio_bridge_destroy(bridge: *mut c_void);
    fn fluidaudio_is_apple_silicon() -> i32;
    fn fluidaudio_initialize_asr(bridge: *mut c_void) -> i32;
    fn fluidaudio_is_asr_available(bridge: *mut c_void) -> i32;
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
    fn fluidaudio_decode_window(
        bridge: *mut c_void,
        index: isize,
        samples: *const f32,
        sample_count: isize,
        out_tokens: *mut *mut i32,
        out_token_count: *mut isize,
    ) -> i32;
    fn fluidaudio_transcribe_with_windows(
        bridge: *mut c_void,
        samples: *const f32,
        sample_count: isize,
        tokens: *const i32,
        token_counts: *const isize,
        window_count: isize,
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

/// The decoder's output for one window: token id, encoder frame, confidence bits
/// and duration in frames.
pub type WindowTokens = Vec<[i32; 4]>;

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
    pub fn init_asr(&self) -> Result<(), String> {
        // SAFETY: `bridge` is live until drop.
        match unsafe { fluidaudio_initialize_asr(self.bridge) } {
            0 => Ok(()),
            _ => Err("Failed to initialize ASR".to_string()),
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

    /// Decode window `index` of a longer clip. `samples` are that window's own,
    /// including its left context; any other length is refused. The window must
    /// not be the clip's last.
    pub fn decode_window(&self, index: usize, samples: &[f32]) -> Result<WindowTokens, String> {
        let mut tokens: *mut i32 = std::ptr::null_mut();
        let mut count = 0_isize;
        // SAFETY: `samples` outlives the synchronous call; the out pointers are valid.
        let status = unsafe {
            fluidaudio_decode_window(
                self.bridge,
                index as isize,
                samples.as_ptr(),
                samples.len() as isize,
                &mut tokens,
                &mut count,
            )
        };
        if status != 0 || tokens.is_null() {
            return Err("Window decode failed".to_string());
        }
        // SAFETY: on success `tokens` holds `count` groups of four `i32`s from `malloc`.
        let decoded = unsafe {
            let decoded = std::slice::from_raw_parts(tokens.cast::<[i32; 4]>(), count as usize);
            let decoded = decoded.to_vec();
            fluidaudio_free(tokens.cast());
            decoded
        };
        Ok(decoded)
    }

    /// [`Self::transcribe_samples`] with the clip's first windows already decoded.
    /// Only the remaining windows run through the model.
    pub fn transcribe_with_windows(
        &self,
        samples: &[f32],
        windows: &[WindowTokens],
    ) -> Result<AsrResult, String> {
        let tokens: Vec<i32> = windows
            .iter()
            .flat_map(|window| window.iter().flatten().copied())
            .collect();
        let counts: Vec<isize> = windows.iter().map(|window| window.len() as isize).collect();
        read_result(|text, confidence, processing_time| {
            // SAFETY: every slice outlives the synchronous call and `counts` sums
            // to the number of token groups.
            unsafe {
                fluidaudio_transcribe_with_windows(
                    self.bridge,
                    samples.as_ptr(),
                    samples.len() as isize,
                    tokens.as_ptr(),
                    counts.as_ptr(),
                    counts.len() as isize,
                    text,
                    confidence,
                    processing_time,
                )
            }
        })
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
