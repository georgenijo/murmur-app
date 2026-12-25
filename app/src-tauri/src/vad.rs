use std::path::PathBuf;
use std::sync::{mpsc, Arc, OnceLock};
use whisper_rs::{WhisperVadContext, WhisperVadContextParams, WhisperVadParams};

type VadFilterResult = Result<(VadResult, Vec<(usize, usize)>), String>;

enum VadRequest {
    Filter {
        model_path: String,
        samples: Arc<Vec<f32>>,
        threshold: f32,
        collect_bounds: bool,
        reply: mpsc::SyncSender<VadFilterResult>,
    },
    /// Which samples to keep, without copying them (disk-backed import).
    Ranges {
        model_path: String,
        samples: Arc<crate::import_scratch::ScratchPcm>,
        threshold: f32,
        reply: mpsc::SyncSender<Result<Vec<(usize, usize)>, String>>,
    },
    HasSpeech {
        model_path: String,
        samples: Vec<f32>,
        threshold: f32,
        reply: mpsc::SyncSender<Result<bool, String>>,
    },
    Unload {
        reply: mpsc::SyncSender<()>,
    },
    #[cfg(test)]
    DebugCacheInfo {
        reply: mpsc::SyncSender<Option<(String, usize)>>,
    },
}

fn ensure_context(
    cached: &mut Option<(String, WhisperVadContext)>,
    model_path: String,
) -> Result<&mut WhisperVadContext, String> {
    if cached
        .as_ref()
        .is_none_or(|(cached_path, _)| cached_path != &model_path)
    {
        let mut ctx_params = WhisperVadContextParams::default();
        ctx_params.set_n_threads(1);
        ctx_params.set_use_gpu(false);
        let context = WhisperVadContext::new(&model_path, ctx_params)
            .map_err(|e| format!("Failed to create VAD context: {}", e))?;
        *cached = Some((model_path, context));
    }
    Ok(&mut cached
        .as_mut()
        .expect("VAD context was initialized above")
        .1)
}

/// Single dedicated VAD worker thread owning the `!Send` `WhisperVadContext`.
/// Guarantees a 100% warm context cache hit rate regardless of which Tokio
/// blocking pool worker dispatches VAD, and keeps only one Silero context in RAM.
static VAD_WORKER: OnceLock<mpsc::Sender<VadRequest>> = OnceLock::new();

fn vad_worker() -> &'static mpsc::Sender<VadRequest> {
    VAD_WORKER.get_or_init(|| {
        let (tx, rx) = mpsc::channel::<VadRequest>();
        let _ = std::thread::Builder::new()
            .name("murmur-vad-worker".to_string())
            .spawn(move || {
                let mut cached: Option<(String, WhisperVadContext)> = None;
                while let Ok(request) = rx.recv() {
                    match request {
                        VadRequest::Filter {
                            model_path,
                            samples,
                            threshold,
                            collect_bounds,
                            reply,
                        } => {
                            let result = (|| {
                                let context = ensure_context(&mut cached, model_path)?;
                                if collect_bounds {
                                    filter_speech_with_context::<true>(context, &samples, threshold)
                                } else {
                                    filter_speech_with_context::<false>(
                                        context, &samples, threshold,
                                    )
                                }
                            })();
                            let _ = reply.send(result);
                        }
                        VadRequest::Ranges {
                            model_path,
                            samples,
                            threshold,
                            reply,
                        } => {
                            let result = ensure_context(&mut cached, model_path)
                                .and_then(|context| speech_ranges(context, &samples, threshold));
                            let _ = reply.send(result);
                        }
                        VadRequest::HasSpeech {
                            model_path,
                            samples,
                            threshold,
                            reply,
                        } => {
                            let result = (|| {
                                let context = ensure_context(&mut cached, model_path)?;
                                has_speech_with_context(context, &samples, threshold)
                            })();
                            let _ = reply.send(result);
                        }
                        VadRequest::Unload { reply } => {
                            cached = None;
                            let _ = reply.send(());
                        }
                        #[cfg(test)]
                        VadRequest::DebugCacheInfo { reply } => {
                            let info = cached.as_ref().map(|(path, ctx)| {
                                (path.clone(), ctx as *const WhisperVadContext as usize)
                            });
                            let _ = reply.send(info);
                        }
                    }
                }
            });
        tx
    })
}

/// Release the cached `WhisperVadContext` on idle timeout so its weights and
/// ggml compute buffers return to the allocator. Reloads lazily on next use.
pub fn unload() {
    let Some(tx) = VAD_WORKER.get() else {
        return;
    };
    let (reply_tx, reply_rx) = mpsc::sync_channel(1);
    if tx.send(VadRequest::Unload { reply: reply_tx }).is_ok() {
        let _ = reply_rx.recv();
    }
}

pub const VAD_MODEL_FILENAME: &str = "ggml-silero-v5.1.2.bin";
pub const VAD_MODEL_URL: &str =
    "https://huggingface.co/ggml-org/whisper-vad/resolve/main/ggml-silero-v5.1.2.bin";
pub(crate) const SPEECH_PAD_MS: i32 = 120;

/// Expected path for the VAD model under the app's models directory.
pub fn vad_model_path() -> Option<PathBuf> {
    #[cfg(test)]
    if let Some(path) = test_seam::model_path() {
        return Some(path);
    }
    dirs::data_dir().map(|d| {
        d.join("local-dictation")
            .join("models")
            .join(VAD_MODEL_FILENAME)
    })
}

/// Check whether the VAD model file exists on disk.
pub fn vad_model_exists() -> bool {
    vad_model_path().is_some_and(|path| {
        crate::model_artifact::binary_model_is_valid(
            &path,
            crate::model_artifact::MIN_VAD_MODEL_BYTES,
        )
    })
}

pub enum VadResult {
    /// No speech detected in the audio.
    NoSpeech,
    /// Speech detected — contains trimmed samples (speech segments only).
    Speech(Vec<f32>),
}

/// Zero is the explicit lowest-latency setting; non-zero values run VAD.
pub fn is_enabled(sensitivity: u32) -> bool {
    sensitivity > 0
}

/// Map the user-facing sensitivity scale to whisper.cpp's VAD threshold.
/// Higher sensitivity keeps more audio, so it uses a lower threshold.
pub fn threshold_for_sensitivity(sensitivity: u32) -> f32 {
    1.0 - (sensitivity.clamp(0, 100) as f32 / 100.0)
}

/// Run Silero VAD on the given 16kHz mono samples and return only speech segments.
///
/// `model_path` must point to a valid Silero VAD GGML model file.
/// This function creates a `WhisperVadContext` which is `!Send`, so it must
/// run entirely within a single thread (use `spawn_blocking`).
pub fn filter_speech(
    model_path: &str,
    samples: &[f32],
    threshold: f32,
) -> Result<VadResult, String> {
    filter_speech_impl::<false>(model_path, Arc::new(samples.to_vec()), threshold)
        .map(|(result, _)| result)
}

/// Zero-copy variant of `filter_speech` for callers that already own an
/// `Arc<Vec<f32>>` (live pipeline and imported files), avoiding duplicating
/// multi-hundred-MB PCM buffers across the VAD worker channel.
pub fn filter_speech_shared(
    model_path: &str,
    samples: Arc<Vec<f32>>,
    threshold: f32,
) -> Result<VadResult, String> {
    filter_speech_impl::<false>(model_path, samples, threshold).map(|(result, _)| result)
}

/// The ranges [`filter_speech_shared`] would keep, empty for no speech.
pub(crate) fn speech_ranges_shared(
    model_path: &str,
    samples: Arc<crate::import_scratch::ScratchPcm>,
    threshold: f32,
) -> Result<Vec<(usize, usize)>, String> {
    let (reply_tx, reply_rx) = mpsc::sync_channel(1);
    vad_worker()
        .send(VadRequest::Ranges {
            model_path: model_path.to_string(),
            samples,
            threshold,
            reply: reply_tx,
        })
        .map_err(|_| "VAD worker stopped".to_string())?;
    reply_rx
        .recv()
        .map_err(|_| "VAD worker dropped reply".to_string())?
}

/// Fast boolean speech check without copying/allocating trimmed output PCM.
pub fn has_speech(model_path: &str, samples: &[f32], threshold: f32) -> Result<bool, String> {
    let (reply_tx, reply_rx) = mpsc::sync_channel(1);
    vad_worker()
        .send(VadRequest::HasSpeech {
            model_path: model_path.to_string(),
            samples: samples.to_vec(),
            threshold,
            reply: reply_tx,
        })
        .map_err(|_| "VAD worker stopped".to_string())?;
    reply_rx
        .recv()
        .map_err(|_| "VAD worker dropped reply".to_string())?
}

/// Same PCM recipe, with padded segment bounds; the streaming VAD tests compare against it.
#[cfg(test)]
pub fn filter_speech_with_segments(
    model_path: &str,
    samples: &[f32],
    threshold: f32,
) -> Result<(VadResult, Vec<(usize, usize)>), String> {
    filter_speech_impl::<true>(model_path, Arc::new(samples.to_vec()), threshold)
}

fn filter_speech_impl<const COLLECT_BOUNDS: bool>(
    model_path: &str,
    samples: Arc<Vec<f32>>,
    threshold: f32,
) -> Result<(VadResult, Vec<(usize, usize)>), String> {
    let (reply_tx, reply_rx) = mpsc::sync_channel(1);
    vad_worker()
        .send(VadRequest::Filter {
            model_path: model_path.to_string(),
            samples,
            threshold,
            collect_bounds: COLLECT_BOUNDS,
            reply: reply_tx,
        })
        .map_err(|_| "VAD worker stopped".to_string())?;
    reply_rx
        .recv()
        .map_err(|_| "VAD worker dropped reply".to_string())?
}

fn has_speech_with_context(
    ctx: &mut WhisperVadContext,
    samples: &[f32],
    threshold: f32,
) -> Result<bool, String> {
    speech_ranges(ctx, samples, threshold).map(|ranges| !ranges.is_empty())
}

fn speech_ranges(
    ctx: &mut WhisperVadContext,
    samples: &[f32],
    threshold: f32,
) -> Result<Vec<(usize, usize)>, String> {
    let mut vad_params = WhisperVadParams::default();
    vad_params.set_threshold(threshold);
    vad_params.set_speech_pad(SPEECH_PAD_MS);

    let segments = ctx
        .segments_from_samples(vad_params, samples)
        .map_err(|e| format!("VAD inference failed: {}", e))?;

    Ok(segments
        .into_iter()
        .map(|seg| segment_sample_bounds(seg.start, seg.end, samples.len()))
        .filter(|(start_idx, end_idx)| start_idx < end_idx)
        .collect())
}

fn filter_speech_with_context<const COLLECT_BOUNDS: bool>(
    ctx: &mut WhisperVadContext,
    samples: &[f32],
    threshold: f32,
) -> Result<(VadResult, Vec<(usize, usize)>), String> {
    let mut vad_params = WhisperVadParams::default();
    vad_params.set_threshold(threshold);
    // Preserve the initial consonant around VAD boundaries. The upstream
    // default is only 30 ms, which is easy to clip when speech begins as the
    // hotkey is pressed.
    vad_params.set_speech_pad(SPEECH_PAD_MS);

    let segments = ctx
        .segments_from_samples(vad_params, samples)
        .map_err(|e| format!("VAD inference failed: {}", e))?;

    if segments.num_segments() == 0 {
        return Ok((VadResult::NoSpeech, Vec::new()));
    }
    Ok(speech_from_segments::<COLLECT_BOUNDS>(
        segments.into_iter().map(|seg| (seg.start, seg.end)),
        samples,
    ))
}

/// One whisper.cpp-style segment (start/end in centiseconds) as sample indices
/// into a clip of `total_samples`. The single place this conversion lives, so
/// the final VAD and the segments `stream_reuse` plans from during recording
/// agree sample for sample.
pub(crate) fn segment_sample_bounds(start: f32, end: f32, total_samples: usize) -> (usize, usize) {
    let sample_rate = 16_000.0_f32;
    // Timestamps are in centiseconds (cs); convert to sample indices.
    let start_idx = ((start / 100.0) * sample_rate) as usize;
    let end_idx = ((end / 100.0) * sample_rate).ceil() as usize;
    (start_idx.min(total_samples), end_idx.min(total_samples))
}

/// Turn whisper.cpp-style segments (start/end in centiseconds) into the kept
/// speech PCM. Shared by the batch VAD above and the incremental VAD in
/// `vad_stream`, so both produce a `VadResult` the same way.
pub(crate) fn speech_from_segments<const COLLECT_BOUNDS: bool>(
    segments: impl IntoIterator<Item = (f32, f32)>,
    samples: &[f32],
) -> (VadResult, Vec<(usize, usize)>) {
    let total_samples = samples.len();
    let ranges: Vec<(usize, usize)> = segments
        .into_iter()
        .map(|(start, end)| segment_sample_bounds(start, end, total_samples))
        .filter(|(start_idx, end_idx)| start_idx < end_idx)
        .collect();
    let kept_len: usize = ranges.iter().map(|(s, e)| e - s).sum();
    let mut speech_samples = Vec::with_capacity(kept_len);
    let mut bounds = if COLLECT_BOUNDS {
        Vec::with_capacity(ranges.len())
    } else {
        Vec::new()
    };

    for (start_idx, end_idx) in ranges {
        if COLLECT_BOUNDS {
            bounds.push((start_idx, end_idx));
        }
        speech_samples.extend_from_slice(&samples[start_idx..end_idx]);
    }

    if speech_samples.is_empty() {
        (VadResult::NoSpeech, bounds)
    } else {
        (VadResult::Speech(speech_samples), bounds)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Public synthetic speech only; never accepts a private corpus path.
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    #[test]
    #[ignore = "loads installed Core ML and VAD models; synthetic fixture diagnostic"]
    fn synthetic_attenuated_speech_and_silence_diagnostic() {
        use crate::transcriber::{
            parse_wav_to_samples, CoreMlBackend, TranscriptionBackend, COREML_MODEL_NAME,
        };
        let path = vad_model_path()
            .filter(|path| path.exists())
            .expect("installed VAD required");
        let fixture =
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../bench/audio/short.wav");
        let clean = parse_wav_to_samples(&std::fs::read(fixture).unwrap()).unwrap();
        assert!(!clean.is_empty());
        let mut backend = CoreMlBackend::new();
        backend
            .load_model(COREML_MODEL_NAME)
            .expect("installed Core ML required");
        for gain_db in [0, -12, -24, -30, -36, -48, -96] {
            let gain = if gain_db == -96 {
                0.0
            } else {
                10.0f32.powf(gain_db as f32 / 20.0)
            };
            let mut samples: Vec<f32> = clean.iter().map(|sample| sample * gain).collect();
            samples.resize(samples.len() + 24_000, 0.0); // 1.5 seconds trailing silence.
            let mut nonempty_previews = 0;
            for end in (12_800..samples.len()).step_by(11_200) {
                let window = &samples[end.saturating_sub(320_000)..end];
                let preview = backend
                    .transcribe_preview(
                        window,
                        "auto",
                        None,
                        true,
                        crate::transcriber::PreviewPass::SyntheticDiagnostic,
                    )
                    .unwrap();
                nonempty_previews += usize::from(!preview.trim().is_empty());
            }
            let (vad_speech, kept_samples, final_nonempty) = match filter_speech(
                path.to_str().unwrap(),
                &samples,
                threshold_for_sensitivity(50),
            )
            .unwrap()
            {
                VadResult::NoSpeech => (false, 0, false),
                VadResult::Speech(kept) => {
                    let final_text = backend.transcribe(&kept, "auto", None, true).unwrap();
                    (true, kept.len(), !final_text.trim().is_empty())
                }
            };
            println!(
                "{}",
                serde_json::json!({
                    "fixture": if gain == 0.0 { "synthetic_silence" } else { "synthetic_short" },
                    "gain_db": gain_db, "input_samples": samples.len(), "kept_samples": kept_samples,
                    "rms": crate::audio::compute_rms(&samples), "peak": crate::audio::compute_peak(&samples),
                    "nonempty_previews": nonempty_previews, "vad_speech": vad_speech,
                    "final_nonempty": final_nonempty, "disagreement": nonempty_previews > 0 && !vad_speech,
                })
            );
            if gain_db == 0 {
                assert!(nonempty_previews > 0 && vad_speech && final_nonempty);
            }
            if gain == 0.0 {
                assert!(!vad_speech);
            }
        }
    }

    #[test]
    fn zero_sensitivity_disables_vad() {
        assert!(!is_enabled(0));
        assert!(is_enabled(1));
        assert!(is_enabled(100));
    }

    #[test]
    fn sensitivity_threshold_mapping_is_clamped_and_shared() {
        assert_eq!(threshold_for_sensitivity(0), 1.0);
        assert_eq!(threshold_for_sensitivity(50), 0.5);
        assert_eq!(threshold_for_sensitivity(100), 0.0);
        assert_eq!(threshold_for_sensitivity(150), 0.0);
    }

    fn cached_context_info() -> Option<(String, usize)> {
        let (reply_tx, reply_rx) = mpsc::sync_channel(1);
        vad_worker()
            .send(VadRequest::DebugCacheInfo { reply: reply_tx })
            .ok()?;
        reply_rx.recv().ok()?
    }

    #[test]
    fn missing_model_returns_an_error_without_populating_cache() {
        let missing = std::env::temp_dir().join("murmur-missing-vad-model.bin");
        let missing = missing.to_string_lossy().into_owned();
        let result = filter_speech(&missing, &[0.0; 16_000], 0.5);
        assert!(result.is_err());
        assert!(
            cached_context_info().is_none_or(|(path, _)| path != missing),
            "a failed context must not be cached"
        );
    }

    #[test]
    fn installed_model_context_is_reused_on_the_same_worker() {
        let Some(path) = vad_model_path().filter(|path| path.exists()) else {
            return;
        };
        let path = path.to_string_lossy().into_owned();
        let samples = vec![0.0; 16_000];
        filter_speech(&path, &samples, 0.5).expect("first VAD pass");
        let first_context = cached_context_info().expect("context should be cached").1;
        let path_clone = path.clone();
        let samples_clone = samples.clone();
        let second_context = std::thread::spawn(move || {
            filter_speech(&path_clone, &samples_clone, 0.5).expect("cross-thread VAD pass");
            cached_context_info().expect("context should be cached").1
        })
        .join()
        .unwrap();
        assert_eq!(first_context, second_context);
    }
}

/// Test-only seam for the VAD model download (Stage 4, #117 replay): a models
/// directory under a temp dir and a fake download that parks until the test
/// releases it. Compiled out of every non-test build; the production path is
/// unchanged. Process-global, so a user installs it for the length of one
/// serialized test run and the guard removes it.
#[cfg(test)]
pub(crate) mod test_seam {
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex};
    use std::task::{Poll, Waker};

    struct Fake {
        model_path: PathBuf,
        released: AtomicBool,
        parked: AtomicBool,
        /// The installer is about to wait for the install lock (D-S2b-12 d).
        reached_lock: AtomicBool,
        waker: Mutex<Option<Waker>>,
    }

    static FAKE: Mutex<Option<Arc<Fake>>> = Mutex::new(None);

    fn current() -> Option<Arc<Fake>> {
        FAKE.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    /// Called by the installer just before it waits for the install lock.
    pub(crate) fn reaching_install_lock() {
        if let Some(fake) = current() {
            fake.reached_lock.store(true, Ordering::SeqCst);
        }
    }

    pub(crate) fn model_path() -> Option<PathBuf> {
        current().map(|fake| fake.model_path.clone())
    }

    /// The fake `stream_download`: for the VAD url, park until released, then write a
    /// model-sized file of zeros to `dest`.
    pub(crate) async fn fake_download(url: &str, dest: &Path) -> Option<Result<u64, String>> {
        if url != super::VAD_MODEL_URL {
            return None;
        }
        let fake = current()?;
        std::future::poll_fn(|context| {
            fake.parked.store(true, Ordering::SeqCst);
            if fake.released.load(Ordering::SeqCst) {
                return Poll::Ready(());
            }
            *fake.waker.lock().unwrap_or_else(|e| e.into_inner()) = Some(context.waker().clone());
            if fake.released.load(Ordering::SeqCst) {
                Poll::Ready(())
            } else {
                Poll::Pending
            }
        })
        .await;
        let bytes = crate::model_artifact::MIN_VAD_MODEL_BYTES;
        Some(
            tokio::fs::write(dest, vec![0_u8; bytes as usize])
                .await
                .map(|()| bytes)
                .map_err(|error| error.to_string()),
        )
    }

    /// How a [`Installed::wait_parked`] ended.
    #[derive(Debug, PartialEq, Eq)]
    pub(crate) enum Parked {
        Arrived,
        WorkerFinished,
        TimedOut,
    }

    /// Installed for one test run; removes the fake on drop.
    pub(crate) struct Installed(Arc<Fake>);

    /// Point the VAD model path at `models_dir` and park the VAD download.
    pub(crate) fn install(models_dir: &Path) -> Installed {
        let fake = Arc::new(Fake {
            model_path: models_dir.join(super::VAD_MODEL_FILENAME),
            released: AtomicBool::new(false),
            parked: AtomicBool::new(false),
            reached_lock: AtomicBool::new(false),
            waker: Mutex::new(None),
        });
        *FAKE.lock().unwrap_or_else(|e| e.into_inner()) = Some(Arc::clone(&fake));
        Installed(fake)
    }

    impl Installed {
        /// Wait until the fake download is parked (the install path reached it), the
        /// worker has finished without reaching it (`finished`), or `timeout` passes.
        /// A failed install (a models directory that cannot be created) never parks,
        /// so the wait must not depend on arrival alone.
        pub(crate) fn wait_parked(
            &self,
            finished: impl Fn() -> bool,
            timeout: std::time::Duration,
        ) -> Parked {
            let deadline = std::time::Instant::now() + timeout;
            loop {
                if self.0.parked.load(Ordering::SeqCst) {
                    return Parked::Arrived;
                }
                if finished() {
                    // The worker may have parked just before finishing.
                    return if self.0.parked.load(Ordering::SeqCst) {
                        Parked::Arrived
                    } else {
                        Parked::WorkerFinished
                    };
                }
                if std::time::Instant::now() >= deadline {
                    return Parked::TimedOut;
                }
                std::thread::yield_now();
            }
        }

        /// Wait until the installer has reached the install lock, or `timeout` passes.
        pub(crate) fn wait_reached_lock(&self, timeout: std::time::Duration) -> bool {
            let deadline = std::time::Instant::now() + timeout;
            while !self.0.reached_lock.load(Ordering::SeqCst) {
                if std::time::Instant::now() >= deadline {
                    return false;
                }
                std::thread::yield_now();
            }
            true
        }

        /// Let the parked download finish.
        pub(crate) fn release(&self) {
            self.0.released.store(true, Ordering::SeqCst);
            let waker = self
                .0
                .waker
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .take();
            if let Some(waker) = waker {
                waker.wake();
            }
        }
    }

    impl Drop for Installed {
        fn drop(&mut self) {
            *FAKE.lock().unwrap_or_else(|e| e.into_inner()) = None;
        }
    }
}
