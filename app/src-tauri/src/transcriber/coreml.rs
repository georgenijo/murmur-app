//! FluidAudio Core ML transcription backend for Apple Silicon Macs.
//!
//! FluidAudio owns its model download and compilation cache under
//! `~/Library/Application Support/FluidAudio/Models`. Murmur deliberately keeps
//! this the new-install default while keeping the existing Whisper and
//! sherpa-onnx paths selectable.

use super::{PreviewPass, TranscriptionBackend};
use fluidaudio_rs::{AsrModel, FluidAudio};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant, UNIX_EPOCH};

pub use super::{is_coreml_model, COREML_MODEL_NAME, COREML_ULTRA_MODEL_NAME};
pub(crate) const V3_CACHE_DIR_NAME: &str = "parakeet-tdt-0.6b-v3";
const ULTRA_CACHE_DIR_NAME: &str = "parakeet-ultra";
const REQUIRED_MODELS: &[&str] = &[
    "Preprocessor.mlmodelc",
    "Encoder.mlmodelc",
    "Decoder.mlmodelc",
    "JointDecisionv3.mlmodelc",
];
const VOCAB_FILE: &str = "parakeet_vocab.json";
const REPAIR_MARKER: &str = ".murmur-coreml-repair-pending-v1";
/// Returned by `load_model` when the cache is missing or incomplete.
pub(crate) const NOT_DOWNLOADED_MESSAGE: &str =
    "Core ML model is not downloaded. Open Settings to download it.";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ModelPreparationPhase {
    Repairing { repeated: bool },
    Initializing,
    Validating,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ModelPreparationError {
    UnknownModel,
    CacheUnavailable,
    RepairStateUnavailable,
    RepairFailed,
    NativeInitializationFailed,
    ValidationFailed,
}

impl std::fmt::Display for ModelPreparationError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let message = match self {
            Self::UnknownModel => "Unknown Core ML model",
            Self::CacheUnavailable => "Could not locate the Core ML model cache",
            Self::RepairStateUnavailable => "Could not record Core ML repair state",
            Self::RepairFailed => "Could not safely repair the incomplete Core ML cache",
            Self::NativeInitializationFailed => "Core ML model initialization failed",
            Self::ValidationFailed => "Core ML setup completed with an incomplete cache",
        };
        formatter.write_str(message)
    }
}

fn cache_root() -> Option<PathBuf> {
    dirs::data_dir().map(|path| path.join("FluidAudio").join("Models"))
}

/// FluidAudio's name for `model_name` and the cache folder it uses.
fn fluid_model(model_name: &str) -> Option<(AsrModel, &'static str)> {
    match model_name {
        COREML_MODEL_NAME => Some((AsrModel::ParakeetV3, V3_CACHE_DIR_NAME)),
        COREML_ULTRA_MODEL_NAME => Some((AsrModel::ParakeetUltra, ULTRA_CACHE_DIR_NAME)),
        _ => None,
    }
}

pub(crate) fn model_dir(model_name: &str) -> Option<PathBuf> {
    let (_, folder) = fluid_model(model_name)?;
    cache_root().map(|path| path.join(folder))
}

/// Records that `model_path` was found incomplete and is being installed again.
fn repair_marker(model_path: &Path) -> Option<PathBuf> {
    let folder = model_path.file_name()?.to_str()?;
    let marker = match folder {
        // The name from before there was a second model.
        V3_CACHE_DIR_NAME => REPAIR_MARKER.to_string(),
        folder => format!("{REPAIR_MARKER}-{folder}"),
    };
    Some(model_path.with_file_name(marker))
}

fn nonempty_file(path: &Path) -> bool {
    path.is_file() && path.metadata().is_ok_and(|metadata| metadata.len() > 0)
}

fn model_exists_at(path: &Path) -> bool {
    REQUIRED_MODELS.iter().all(|model| {
        let compiled = path.join(model);
        compiled.is_dir()
            && nonempty_file(&compiled.join("coremldata.bin"))
            && nonempty_file(&compiled.join("weights").join("weight.bin"))
    }) && nonempty_file(&path.join(VOCAB_FILE))
}

fn cache_requires_repair(path: &Path) -> bool {
    path.exists() && !model_exists_at(path)
}

fn remove_incomplete_cache(path: &Path) -> Result<(), String> {
    let metadata = std::fs::symlink_metadata(path)
        .map_err(|error| format!("Could not inspect incomplete Core ML cache: {error}"))?;
    let result = if metadata.file_type().is_dir() {
        std::fs::remove_dir_all(path)
    } else {
        std::fs::remove_file(path)
    };
    result.map_err(|error| format!("Could not remove incomplete Core ML cache: {error}"))
}

fn marker_is_pending(path: &Path) -> Result<bool, ModelPreparationError> {
    match std::fs::symlink_metadata(path) {
        Ok(metadata) if metadata.file_type().is_file() => Ok(true),
        Ok(_) => Err(ModelPreparationError::RepairStateUnavailable),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(_) => Err(ModelPreparationError::RepairStateUnavailable),
    }
}

fn write_repair_marker(path: &Path) -> Result<(), ModelPreparationError> {
    let parent = path
        .parent()
        .ok_or(ModelPreparationError::RepairStateUnavailable)?;
    std::fs::create_dir_all(parent).map_err(|_| ModelPreparationError::RepairStateUnavailable)?;
    let temporary = parent.join(format!("{REPAIR_MARKER}.{}.tmp", std::process::id()));
    let write_result = (|| {
        let mut file = std::fs::OpenOptions::new()
            .create(true)
            .truncate(true)
            .write(true)
            .open(&temporary)
            .map_err(|_| ModelPreparationError::RepairStateUnavailable)?;
        file.write_all(b"1\n")
            .map_err(|_| ModelPreparationError::RepairStateUnavailable)?;
        file.sync_all()
            .map_err(|_| ModelPreparationError::RepairStateUnavailable)?;
        std::fs::rename(&temporary, path).map_err(|_| ModelPreparationError::RepairStateUnavailable)
    })();
    if write_result.is_err() {
        let _ = std::fs::remove_file(&temporary);
    }
    write_result
}

fn prepare_model_at<F, I>(
    model_name: &str,
    model_path: &Path,
    repair_marker: &Path,
    mut observe: F,
    initialize: I,
) -> Result<(), ModelPreparationError>
where
    F: FnMut(ModelPreparationPhase),
    I: FnOnce() -> Result<(), ModelPreparationError>,
{
    if !is_coreml_model(model_name) {
        return Err(ModelPreparationError::UnknownModel);
    }

    if cache_requires_repair(model_path) {
        let repeated = marker_is_pending(repair_marker)?;
        write_repair_marker(repair_marker)?;
        observe(ModelPreparationPhase::Repairing { repeated });
        remove_incomplete_cache(model_path).map_err(|_| ModelPreparationError::RepairFailed)?;
    }

    observe(ModelPreparationPhase::Initializing);
    initialize()?;
    observe(ModelPreparationPhase::Validating);
    if !model_exists_at(model_path) {
        return Err(ModelPreparationError::ValidationFailed);
    }

    let _ = std::fs::remove_file(repair_marker);
    Ok(())
}

/// True when the cache directory exists but is not a complete model. A model that
/// was never downloaded, or was cleanly removed, has no directory and is false.
pub(crate) fn model_cache_incomplete(model_name: &str) -> bool {
    model_cache_incomplete_at(model_name, model_dir(model_name).as_deref())
}

fn model_cache_incomplete_at(model_name: &str, cache: Option<&Path>) -> bool {
    is_coreml_model(model_name) && cache.is_some_and(cache_requires_repair)
}

pub fn specific_model_exists(model_name: &str) -> bool {
    #[cfg(debug_assertions)]
    if std::env::var("MURMUR_COREML_FORCE_NOT_INSTALLED").as_deref() == Ok("1") {
        return false;
    }
    cfg!(target_arch = "aarch64")
        && model_dir(model_name)
            .as_deref()
            .is_some_and(model_exists_at)
}

fn new_engine() -> Result<FluidAudio, String> {
    let engine = FluidAudio::new().map_err(|error| format!("FluidAudio setup failed: {error}"))?;
    if !engine.is_apple_silicon() {
        return Err("FluidAudio Core ML transcription requires Apple Silicon".to_string());
    }
    Ok(engine)
}

/// Download, compile, and validate the FluidAudio model cache.
///
/// This is synchronous because the upstream Rust bridge exposes a synchronous
/// initializer. Callers must run it on a blocking worker.
pub fn prepare_model(model_name: &str) -> Result<(), String> {
    prepare_model_with_observer(model_name, |_| {}).map_err(|error| error.to_string())
}

pub(crate) fn prepare_model_with_observer<F>(
    model_name: &str,
    mut observe: F,
) -> Result<(), ModelPreparationError>
where
    F: FnMut(ModelPreparationPhase),
{
    let (model, _) = fluid_model(model_name).ok_or(ModelPreparationError::UnknownModel)?;
    let model_path = model_dir(model_name).ok_or(ModelPreparationError::CacheUnavailable)?;
    let repair_marker =
        repair_marker(&model_path).ok_or(ModelPreparationError::CacheUnavailable)?;
    prepare_model_at(
        model_name,
        &model_path,
        &repair_marker,
        |phase| {
            if matches!(phase, ModelPreparationPhase::Repairing { .. }) {
                tracing::warn!(target: "pipeline", "coreml_repairing_incomplete_cache");
            }
            observe(phase);
        },
        || {
            let engine =
                new_engine().map_err(|_| ModelPreparationError::NativeInitializationFailed)?;
            engine
                .init_asr(model)
                .map_err(|_| ModelPreparationError::NativeInitializationFailed)
        },
    )
}

enum Input<'a> {
    Samples(&'a [f32]),
    /// Samples whose start went through `decode_ahead`.
    DecodedAhead(&'a [f32], &'a mut usize),
    /// A WAV and its sample count.
    Wav(&'a Path, usize),
}

#[derive(Default)]
pub struct CoreMlBackend {
    engine: Option<FluidAudio>,
    loaded_model_name: Option<String>,
    /// What the loaded engine was last given.
    vocabulary: Vec<String>,
}

impl CoreMlBackend {
    fn engine(&self) -> Result<&FluidAudio, String> {
        self.engine
            .as_ref()
            .ok_or_else(|| "Core ML model not loaded. Call load_model() first.".to_string())
    }

    fn transcribe_pass(
        &mut self,
        input: Input<'_>,
        smart_punctuation: bool,
        pass: Option<PreviewPass>,
    ) -> Result<String, String> {
        let pass_kind = if pass.is_some() { "preview" } else { "final" };
        let recording_id = pass.and_then(PreviewPass::recording_id);
        let engine = self.engine()?;
        let (sample_count, result) = match input {
            Input::Samples(samples) => (samples.len(), engine.transcribe_samples(samples)),
            Input::DecodedAhead(samples, reused) => (
                samples.len(),
                engine
                    .transcribe_decoded_ahead(samples)
                    .map(|(result, windows)| {
                        *reused = windows;
                        result
                    }),
            ),
            Input::Wav(path, sample_count) => (sample_count, engine.transcribe_file(path)),
        };
        let result = result.map_err(|error| {
            tracing::warn!(target: "pipeline", pass_kind, recording_id, "coreml_transcription_failed");
            format!("Core ML transcription failed: {error}")
        })?;
        let text = normalize_result_text(&result.text);
        let output = if smart_punctuation {
            text
        } else {
            strip_punctuation(&text)
        };

        tracing::debug!(
            target: "pipeline",
            pass_kind,
            recording_id,
            confidence = result.confidence as f64,
            model_processing_ms = (result.processing_time * 1000.0) as u64,
            "coreml_transcription_complete"
        );

        if output.trim().is_empty() {
            let normalized = if smart_punctuation {
                std::borrow::Cow::Borrowed(output.as_str())
            } else {
                std::borrow::Cow::Owned(normalize_result_text(&result.text))
            };
            report_empty_output(pass, sample_count, &result.text, &normalized);
        }
        Ok(output)
    }

    pub fn new() -> Self {
        Self::default()
    }
}

impl TranscriptionBackend for CoreMlBackend {
    fn name(&self) -> &str {
        "coreml"
    }

    fn load_model(&mut self, model_name: &str) -> Result<(), String> {
        if self.is_model_loaded(model_name) {
            tracing::info!(
                target: "pipeline",
                rss_mb = crate::resource_monitor::get_process_rss_mb(),
                "coreml_cache_hit"
            );
            return Ok(());
        }
        let Some((model, _)) = fluid_model(model_name) else {
            return Err(format!("Unknown Core ML model '{model_name}'"));
        };
        if !specific_model_exists(model_name) {
            return Err(NOT_DOWNLOADED_MESSAGE.to_string());
        }

        self.reset();
        let engine = new_engine()?;
        engine
            .init_asr(model)
            .map_err(|error| format!("Failed to load Core ML model: {error}"))?;
        if !engine.is_asr_available() {
            return Err("FluidAudio initialized without an available ASR model".to_string());
        }

        self.engine = Some(engine);
        self.loaded_model_name = Some(model_name.to_string());
        tracing::info!(
            target: "pipeline",
            rss_mb = crate::resource_monitor::get_process_rss_mb(),
            model = model_name,
            "coreml_cache_miss"
        );
        Ok(())
    }

    fn is_model_loaded(&self, model_name: &str) -> bool {
        self.loaded_model_name.as_deref() == Some(model_name)
            && self
                .engine
                .as_ref()
                .is_some_and(FluidAudio::is_asr_available)
    }

    fn transcribe(
        &mut self,
        samples: &[f32],
        _language: &str,
        _initial_prompt: Option<&str>,
        smart_punctuation: bool,
    ) -> Result<String, String> {
        self.transcribe_pass(Input::Samples(samples), smart_punctuation, None)
    }

    fn transcribe_preview(
        &mut self,
        samples: &[f32],
        _language: &str,
        _initial_prompt: Option<&str>,
        smart_punctuation: bool,
        pass: PreviewPass,
    ) -> Result<String, String> {
        self.transcribe_pass(Input::Samples(samples), smart_punctuation, Some(pass))
    }

    fn transcribe_wav_file(
        &mut self,
        path: &Path,
        sample_count: usize,
        smart_punctuation: bool,
    ) -> Result<String, String> {
        self.transcribe_pass(Input::Wav(path, sample_count), smart_punctuation, None)
    }

    fn set_vocabulary(&mut self, terms: &[String]) {
        if self.vocabulary == terms {
            return;
        }
        // Dictation still works without the words, so this never fails it.
        match self
            .engine()
            .and_then(|engine| engine.set_vocabulary(terms))
        {
            Ok(()) => self.vocabulary = terms.to_vec(),
            Err(_) => tracing::warn!(target: "pipeline", "coreml_vocabulary_not_set"),
        }
    }

    fn decode_ahead(&mut self, samples: &[f32], first: bool) -> Result<(), String> {
        self.engine()?.decode_ahead(samples, first)
    }

    fn transcribe_decoded_ahead(
        &mut self,
        samples: &[f32],
        smart_punctuation: bool,
    ) -> Result<(String, usize), String> {
        let mut reused = 0;
        let input = Input::DecodedAhead(samples, &mut reused);
        let text = self.transcribe_pass(input, smart_punctuation, None)?;
        Ok((text, reused))
    }

    fn token_count(&self, _text: &str) -> Option<usize> {
        None
    }

    fn model_exists(&self) -> bool {
        [COREML_ULTRA_MODEL_NAME, COREML_MODEL_NAME]
            .into_iter()
            .any(specific_model_exists)
    }

    fn models_dir(&self) -> Result<PathBuf, String> {
        cache_root().ok_or_else(|| "Could not find FluidAudio model directory".to_string())
    }

    fn reset(&mut self) {
        if self.engine.is_some() {
            tracing::info!(target: "pipeline", "coreml: releasing FluidAudio engine");
        }
        self.engine = None;
        self.loaded_model_name = None;
        self.vocabulary.clear();
    }
}

fn report_empty_output(
    pass: Option<PreviewPass>,
    sample_count: usize,
    raw: &str,
    normalized: &str,
) {
    let pass_kind = if pass.is_some() { "preview" } else { "final" };
    let recording_id = pass.and_then(PreviewPass::recording_id);
    if pass.is_some() {
        tracing::debug!(target: "pipeline", pass_kind, recording_id, input_sample_count = sample_count, "coreml_empty_output");
    } else {
        let diagnostics = empty_output_diagnostics(sample_count, raw, normalized);
        tracing::warn!(
            target: "pipeline",
            pass_kind,
            input_sample_count = diagnostics.input_sample_count,
            raw_output_length = diagnostics.raw_output_length,
            normalized_length = diagnostics.normalized_length,
            period_only = diagnostics.period_only,
            "coreml_empty_output"
        );
    }
}

fn strip_punctuation(input: &str) -> String {
    input
        .chars()
        .map(|character| match character {
            '.' | ',' | '!' | '?' | ';' | ':' | '"' | '\u{201c}' | '\u{201d}' | '\u{2014}'
            | '\u{2013}' | '\u{2026}' => ' ',
            other => other,
        })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

#[derive(Debug, PartialEq)]
struct EmptyOutputDiagnostics {
    input_sample_count: usize,
    raw_output_length: usize,
    normalized_length: usize,
    period_only: bool,
}

fn empty_output_diagnostics(
    input_sample_count: usize,
    raw_output: &str,
    normalized_output: &str,
) -> EmptyOutputDiagnostics {
    let raw_trimmed = raw_output.trim();
    EmptyOutputDiagnostics {
        input_sample_count,
        raw_output_length: raw_output.chars().count(),
        normalized_length: normalized_output.chars().count(),
        period_only: !raw_trimmed.is_empty()
            && raw_trimmed.chars().all(|character| character == '.'),
    }
}

/// FluidAudio can occasionally emit a standalone sentence-boundary token at
/// the beginning of an otherwise valid transcript. Remove only that exact
/// artifact so meaningful leading punctuation such as `.NET` and `...` stays
/// untouched.
fn normalize_result_text(input: &str) -> String {
    let trimmed = input.trim();
    if !trimmed.is_empty() && trimmed.chars().all(|character| character == '.') {
        return String::new();
    }

    let Some(after_period) = trimmed.strip_prefix('.') else {
        return trimmed.to_string();
    };

    if after_period.starts_with(char::is_whitespace) {
        let transcript = after_period.trim_start();
        if !transcript.is_empty() && !transcript.starts_with('.') {
            return transcript.to_string();
        }
    }

    trimmed.to_string()
}

// ---------------------------------------------------------------------------
// Core ML E5RT compiled ANE cache integrity watchdog
// ---------------------------------------------------------------------------

const E5_BUNDLE_CACHE_SUBDIR: &str = "com.apple.e5rt.e5bundlecache";
const E5_CACHE_REPAIR_COOLDOWN: Duration = Duration::from_secs(5 * 60);
const E5_CACHE_MAX_DEPTH: usize = 3;
const E5_CACHE_MAX_ENTRIES: usize = 256;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum E5CacheDrift {
    Missing,
    Changed,
}

impl E5CacheDrift {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Missing => "missing",
            Self::Changed => "changed",
        }
    }
}

pub(crate) fn e5_cache_dir_for_bundle(bundle_id: &str) -> Option<PathBuf> {
    if bundle_id.is_empty() {
        return None;
    }
    dirs::cache_dir().map(|dir| dir.join(bundle_id).join(E5_BUNDLE_CACHE_SUBDIR))
}

fn collect_e5_cache_entries(
    dir: &Path,
    prefix: &str,
    depth: usize,
    entries: &mut Vec<(String, bool, u64, u32)>,
    saw_bundle: &mut bool,
) {
    if depth == 0 || entries.len() >= E5_CACHE_MAX_ENTRIES {
        return;
    }
    let Ok(read_dir) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in read_dir.flatten() {
        if entries.len() >= E5_CACHE_MAX_ENTRIES {
            break;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }
        let rel = if prefix.is_empty() {
            name.clone()
        } else {
            format!("{prefix}/{name}")
        };
        let Ok(metadata) = entry.metadata() else {
            continue;
        };
        let is_dir = metadata.is_dir();
        let (secs, nanos) = metadata
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| (d.as_secs(), d.subsec_nanos()))
            .unwrap_or((0, 0));
        if name.ends_with(".bundle") {
            *saw_bundle = true;
        }
        entries.push((rel.clone(), is_dir, secs, nanos));
        if is_dir && !name.ends_with(".bundle") && depth > 1 {
            collect_e5_cache_entries(&entry.path(), &rel, depth - 1, entries, saw_bundle);
        }
    }
}

/// Fast metadata-only fingerprint of macOS's Core ML E5RT compiled ANE bundle
/// cache (`~/Library/Caches/<bundle_id>/com.apple.e5rt.e5bundlecache/`).
/// Returns `None` when the cache is absent or has no `.bundle` entries.
pub(crate) fn e5_cache_fingerprint_at(cache_dir: &Path) -> Option<u64> {
    if !cache_dir.is_dir() {
        return None;
    }
    let mut entries = Vec::new();
    let mut saw_bundle = false;
    collect_e5_cache_entries(
        cache_dir,
        "",
        E5_CACHE_MAX_DEPTH,
        &mut entries,
        &mut saw_bundle,
    );
    if !saw_bundle {
        return None;
    }
    entries.sort_unstable_by(|a, b| a.0.cmp(&b.0));

    // Deterministic FNV-1a 64-bit hash over sorted entry metadata.
    let mut hash: u64 = 0xcbf29ce484222325;
    let mix = |h: &mut u64, bytes: &[u8]| {
        for &byte in bytes {
            *h ^= u64::from(byte);
            *h = h.wrapping_mul(0x100000001b3);
        }
    };
    for (rel, is_dir, secs, nanos) in entries {
        mix(&mut hash, rel.as_bytes());
        mix(&mut hash, &[u8::from(is_dir)]);
        mix(&mut hash, &secs.to_le_bytes());
        mix(&mut hash, &nanos.to_le_bytes());
    }
    Some(hash)
}

pub(crate) fn e5_cache_fingerprint_for_bundle(bundle_id: &str) -> Option<u64> {
    let dir = e5_cache_dir_for_bundle(bundle_id)?;
    e5_cache_fingerprint_at(&dir)
}

#[derive(Default)]
struct E5CacheWatchState {
    healthy_fingerprint: Option<u64>,
    repair_in_flight: bool,
    last_attempted_drift: Option<Option<u64>>,
    last_repair_attempt_at: Option<Instant>,
}

impl E5CacheWatchState {
    fn record_healthy(&mut self, current_fp: Option<u64>) {
        self.repair_in_flight = false;
        if let Some(fp) = current_fp {
            self.healthy_fingerprint = Some(fp);
            self.last_attempted_drift = None;
        }
    }

    fn finish_repair_failed(&mut self) {
        self.repair_in_flight = false;
    }

    fn try_begin_repair(&mut self, current_fp: Option<u64>, now: Instant) -> Option<E5CacheDrift> {
        let healthy = self.healthy_fingerprint?;
        if current_fp == Some(healthy) {
            self.last_attempted_drift = None;
            return None;
        }
        if self.repair_in_flight {
            return None;
        }
        if self.last_attempted_drift == Some(current_fp) {
            return None;
        }
        if self
            .last_repair_attempt_at
            .is_some_and(|at| now.saturating_duration_since(at) < E5_CACHE_REPAIR_COOLDOWN)
        {
            return None;
        }
        self.repair_in_flight = true;
        self.last_attempted_drift = Some(current_fp);
        self.last_repair_attempt_at = Some(now);
        Some(match current_fp {
            None => E5CacheDrift::Missing,
            Some(_) => E5CacheDrift::Changed,
        })
    }
}

static E5_CACHE_WATCH: LazyLock<Mutex<E5CacheWatchState>> =
    LazyLock::new(|| Mutex::new(E5CacheWatchState::default()));

pub(crate) struct E5CacheRepairGuard {
    drift: E5CacheDrift,
    bundle_id: String,
    completed: bool,
}

impl E5CacheRepairGuard {
    pub(crate) fn drift(&self) -> E5CacheDrift {
        self.drift
    }

    pub(crate) fn mark_repaired(mut self) {
        self.completed = true;
        record_healthy_e5_cache_for_bundle(&self.bundle_id);
    }
}

impl Drop for E5CacheRepairGuard {
    fn drop(&mut self) {
        if !self.completed {
            E5_CACHE_WATCH
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .finish_repair_failed();
        }
    }
}

pub(crate) fn record_healthy_e5_cache_for_bundle(bundle_id: &str) {
    let fp = e5_cache_fingerprint_for_bundle(bundle_id);
    E5_CACHE_WATCH
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .record_healthy(fp);
}

pub(crate) fn try_begin_e5_cache_repair(bundle_id: &str) -> Option<E5CacheRepairGuard> {
    // Cheap lock check first: skip filesystem stats completely until at least
    // one healthy Core ML load has established a baseline fingerprint.
    {
        let state = E5_CACHE_WATCH
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if state.healthy_fingerprint.is_none() || state.repair_in_flight {
            return None;
        }
    }
    let current_fp = e5_cache_fingerprint_for_bundle(bundle_id);
    let drift = E5_CACHE_WATCH
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .try_begin_repair(current_fp, Instant::now())?;
    Some(E5CacheRepairGuard {
        drift,
        bundle_id: bundle_id.to_string(),
        completed: false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn preview_empty_diagnostics_are_debug_but_final_remains_warn() {
        use std::sync::{Arc, Mutex};
        use tracing_subscriber::layer::{Context, SubscriberExt};
        use tracing_subscriber::Layer;
        #[derive(Clone)]
        struct Levels(Arc<Mutex<Vec<tracing::Level>>>);
        impl<S: tracing::Subscriber> Layer<S> for Levels {
            fn on_event(&self, event: &tracing::Event<'_>, _: Context<'_, S>) {
                self.0.lock().unwrap().push(*event.metadata().level());
            }
        }
        let levels = Arc::new(Mutex::new(Vec::new()));
        let subscriber = tracing_subscriber::Registry::default().with(Levels(levels.clone()));
        tracing::subscriber::with_default(subscriber, || {
            report_empty_output(Some(PreviewPass::Dictation(41)), 16_000, ".", "");
            report_empty_output(None, 16_000, ".", "");
        });
        assert_eq!(
            *levels.lock().unwrap(),
            [tracing::Level::DEBUG, tracing::Level::WARN]
        );
    }

    fn test_dir() -> PathBuf {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        std::env::temp_dir().join(format!("murmur-coreml-test-{}-{nonce}", std::process::id()))
    }

    fn write_complete_model(path: &Path) {
        fs::create_dir_all(path).unwrap();
        for model in REQUIRED_MODELS {
            let compiled = path.join(model);
            fs::create_dir_all(compiled.join("weights")).unwrap();
            fs::write(compiled.join("coremldata.bin"), b"compiled").unwrap();
            fs::write(compiled.join("weights/weight.bin"), b"weights").unwrap();
        }
        fs::write(path.join(VOCAB_FILE), b"{}").unwrap();
    }

    #[test]
    fn partial_cache_is_repaired_and_marker_is_cleared_after_success() {
        let root = test_dir();
        let model = root.join(V3_CACHE_DIR_NAME);
        let marker = root.join(REPAIR_MARKER);
        fs::create_dir_all(&model).unwrap();
        fs::write(model.join(VOCAB_FILE), b"partial").unwrap();
        let mut phases = Vec::new();

        prepare_model_at(
            COREML_MODEL_NAME,
            &model,
            &marker,
            |phase| phases.push(phase),
            || {
                write_complete_model(&model);
                Ok(())
            },
        )
        .unwrap();

        assert_eq!(
            phases,
            vec![
                ModelPreparationPhase::Repairing { repeated: false },
                ModelPreparationPhase::Initializing,
                ModelPreparationPhase::Validating,
            ]
        );
        assert!(model_exists_at(&model));
        assert!(!marker.exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn repeated_incomplete_cache_repair_is_detected_across_attempts() {
        let root = test_dir();
        let model = root.join(V3_CACHE_DIR_NAME);
        let marker = root.join(REPAIR_MARKER);
        fs::create_dir_all(&model).unwrap();
        fs::write(model.join(VOCAB_FILE), b"partial").unwrap();
        fs::write(&marker, b"1\n").unwrap();
        let mut phases = Vec::new();

        let result = prepare_model_at(
            COREML_MODEL_NAME,
            &model,
            &marker,
            |phase| phases.push(phase),
            || Err(ModelPreparationError::NativeInitializationFailed),
        );

        assert_eq!(
            result,
            Err(ModelPreparationError::NativeInitializationFailed)
        );
        assert_eq!(
            phases,
            vec![
                ModelPreparationPhase::Repairing { repeated: true },
                ModelPreparationPhase::Initializing,
            ]
        );
        assert!(marker.is_file());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn initializer_success_without_complete_artifacts_fails_validation() {
        let root = test_dir();
        let model = root.join(V3_CACHE_DIR_NAME);
        let marker = root.join(REPAIR_MARKER);
        let mut phases = Vec::new();

        let result = prepare_model_at(
            COREML_MODEL_NAME,
            &model,
            &marker,
            |phase| phases.push(phase),
            || Ok(()),
        );

        assert_eq!(result, Err(ModelPreparationError::ValidationFailed));
        assert_eq!(
            phases,
            vec![
                ModelPreparationPhase::Initializing,
                ModelPreparationPhase::Validating,
            ]
        );
        assert!(!model.exists());
    }

    #[test]
    fn classifies_only_the_explicit_coreml_model() {
        assert!(is_coreml_model(COREML_MODEL_NAME));
        assert!(is_coreml_model(COREML_ULTRA_MODEL_NAME));
        assert!(!is_coreml_model("parakeet-tdt-0.6b-v2-fp16"));
        assert!(!is_coreml_model("base.en"));
    }

    #[test]
    fn each_coreml_model_has_its_own_folder_and_repair_marker() {
        let v3 = model_dir(COREML_MODEL_NAME).unwrap();
        let ultra = model_dir(COREML_ULTRA_MODEL_NAME).unwrap();
        assert!(v3.ends_with("FluidAudio/Models/parakeet-tdt-0.6b-v3"));
        assert!(ultra.ends_with("FluidAudio/Models/parakeet-ultra"));
        assert_eq!(model_dir("base.en"), None);
        assert!(repair_marker(&v3).unwrap().ends_with(REPAIR_MARKER));
        assert_ne!(repair_marker(&v3), repair_marker(&ultra));
    }

    #[test]
    fn removes_isolated_leading_period_artifact() {
        assert_eq!(normalize_result_text(". Hello there."), "Hello there.");
        assert_eq!(normalize_result_text("  .\nHello there.  "), "Hello there.");
        assert_eq!(normalize_result_text("."), "");
        assert_eq!(normalize_result_text(" ... "), "");
    }

    #[test]
    fn preserves_meaningful_leading_punctuation() {
        assert_eq!(normalize_result_text(".NET is fast."), ".NET is fast.");
        assert_eq!(normalize_result_text("...and then."), "...and then.");
        assert_eq!(normalize_result_text("Hello there."), "Hello there.");
    }

    #[test]
    fn empty_output_diagnostics_are_privacy_safe_and_complete() {
        let diagnostics = empty_output_diagnostics(12_345, " ... ", "");
        assert_eq!(
            diagnostics,
            EmptyOutputDiagnostics {
                input_sample_count: 12_345,
                raw_output_length: 5,
                normalized_length: 0,
                period_only: true,
            }
        );

        let diagnostics = empty_output_diagnostics(80, "", "");
        assert_eq!(diagnostics.raw_output_length, 0);
        assert!(!diagnostics.period_only);
    }

    #[test]
    fn complete_cache_requires_every_nonempty_component() {
        let path = test_dir();
        write_complete_model(&path);
        assert!(model_exists_at(&path));

        fs::write(path.join("Encoder.mlmodelc/coremldata.bin"), b"").unwrap();
        assert!(!model_exists_at(&path));

        fs::write(path.join("Encoder.mlmodelc/coremldata.bin"), b"compiled").unwrap();
        fs::write(path.join("Encoder.mlmodelc/weights/weight.bin"), b"").unwrap();
        assert!(!model_exists_at(&path));
        fs::remove_dir_all(path).unwrap();
    }

    #[test]
    fn partial_cache_is_not_ready() {
        let path = test_dir();
        fs::create_dir_all(path.join("Preprocessor.mlmodelc")).unwrap();
        fs::write(
            path.join("Preprocessor.mlmodelc/coremldata.bin"),
            b"compiled",
        )
        .unwrap();
        assert!(!model_exists_at(&path));
        fs::remove_dir_all(path).unwrap();
    }

    #[test]
    fn repair_is_requested_only_for_an_existing_incomplete_cache() {
        let path = test_dir();
        assert!(!cache_requires_repair(&path));

        fs::create_dir_all(path.join("Preprocessor.mlmodelc")).unwrap();
        assert!(cache_requires_repair(&path));

        write_complete_model(&path);
        assert!(!cache_requires_repair(&path));
        fs::remove_dir_all(path).unwrap();
    }

    #[test]
    fn cache_incomplete_signal_is_true_only_for_a_partial_cache() {
        let path = test_dir();
        let name = "parakeet-tdt-0.6b-v3-coreml";
        // Never downloaded or cleanly removed: no directory, no signal.
        assert!(!model_cache_incomplete_at(name, Some(&path)));
        assert!(!model_cache_incomplete_at(name, None));

        fs::create_dir_all(path.join("Preprocessor.mlmodelc")).unwrap();
        assert!(model_cache_incomplete_at(name, Some(&path)));
        assert!(!model_cache_incomplete_at("base.en", Some(&path)));

        write_complete_model(&path);
        assert!(!model_cache_incomplete_at(name, Some(&path)));
        fs::remove_dir_all(path).unwrap();
    }

    #[test]
    fn punctuation_setting_preserves_words() {
        assert_eq!(strip_punctuation("Hello, Core ML!"), "Hello Core ML");
    }

    #[test]
    fn e5_cache_fingerprint_detects_missing_and_replaced_bundles() {
        let root = test_dir();
        assert_eq!(e5_cache_fingerprint_at(&root), None);

        // Directory without `.bundle` entries is treated as absent/empty.
        let model_dir = root.join("26B131").join("72C087C0");
        fs::create_dir_all(&model_dir).unwrap();
        assert_eq!(e5_cache_fingerprint_at(&root), None);

        let bundle_a = model_dir.join("AAA111.bundle");
        fs::create_dir_all(&bundle_a).unwrap();
        let fp_a = e5_cache_fingerprint_at(&root).expect("fingerprint with bundle");
        assert_eq!(e5_cache_fingerprint_at(&root), Some(fp_a));

        // Simulating an SDK/build mismatch replacing the compiled `.bundle` hash.
        fs::remove_dir_all(&bundle_a).unwrap();
        let bundle_b = model_dir.join("BBB222.bundle");
        fs::create_dir_all(&bundle_b).unwrap();
        let fp_b = e5_cache_fingerprint_at(&root).expect("fingerprint after replacement");
        assert_ne!(fp_a, fp_b);

        // Simulating macOS cache eviction removing the entire E5 cache.
        fs::remove_dir_all(&root).unwrap();
        assert_eq!(e5_cache_fingerprint_at(&root), None);
    }

    #[test]
    fn e5_cache_watch_state_enforces_single_flight_dedupe_and_cooldown() {
        let t0 = Instant::now();
        let mut watch = E5CacheWatchState::default();

        // No baseline yet -> never triggers repair.
        assert_eq!(watch.try_begin_repair(None, t0), None);
        assert_eq!(watch.try_begin_repair(Some(111), t0), None);

        // Baseline recorded -> matching fingerprint is healthy.
        watch.record_healthy(Some(111));
        assert_eq!(watch.try_begin_repair(Some(111), t0), None);

        // External overwrite -> triggers repair once, blocks concurrent attempts.
        assert_eq!(
            watch.try_begin_repair(Some(222), t0),
            Some(E5CacheDrift::Changed)
        );
        assert_eq!(watch.try_begin_repair(Some(222), t0), None);
        assert_eq!(watch.try_begin_repair(None, t0), None);

        // Failed repair does not loop on the same stale fingerprint even after cooldown.
        watch.finish_repair_failed();
        assert_eq!(
            watch.try_begin_repair(
                Some(222),
                t0 + E5_CACHE_REPAIR_COOLDOWN + Duration::from_secs(1)
            ),
            None
        );

        // A *different* drift (cache deleted) is blocked during cooldown, allowed after cooldown.
        assert_eq!(
            watch.try_begin_repair(None, t0 + Duration::from_secs(30)),
            None
        );
        let t1 = t0 + E5_CACHE_REPAIR_COOLDOWN + Duration::from_secs(1);
        assert_eq!(
            watch.try_begin_repair(None, t1),
            Some(E5CacheDrift::Missing)
        );

        // Recording healthy updates baseline and clears in-flight/dedupe state.
        watch.record_healthy(Some(333));
        assert_eq!(watch.try_begin_repair(Some(333), t1), None);
        let t2 = t1 + E5_CACHE_REPAIR_COOLDOWN + Duration::from_secs(1);
        assert_eq!(
            watch.try_begin_repair(Some(444), t2),
            Some(E5CacheDrift::Changed)
        );
    }
}
