//! Resumable download of the Core ML models (off by default).
//!
//! FluidAudio downloads and loads in one call and deletes its whole cache after
//! any error, so one dropped connection costs every finished byte. Here Murmur
//! downloads the same files itself, checks each against a compiled SHA-256 and
//! publishes the finished set into FluidAudio's cache in one rename. The
//! installer worker then only loads and compiles.
//!
//! Verified files live in `STAGING_DIR` until the worker has succeeded, because
//! FluidAudio also deletes its cache when a load fails.
//!
//! The URLs name the repository revision whose files match the manifest, so a
//! later upstream change cannot break a resume. If a file is missing or differs
//! anyway, `SourceChanged` tells the caller to use FluidAudio's own installer
//! instead of failing for good.

use crate::diarization_model::file_matches;
use crate::model_download::{self, transfer_pinned, Cancellation, PinnedError};
use crate::transcriber::coreml::{COREML_ULTRA_MODEL_NAME, V3_CACHE_DIR_NAME};
use serde::Deserialize;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::Duration;

const V3_REPO: &str = concat!(
    "FluidInference/parakeet-tdt-0.6b-v3-coreml/resolve/",
    "7dd20fe6b1797d35f5e3307e8b1732d9a178edfe"
);
const ULTRA_REPO: &str = concat!(
    "FluidInference/parakeet-ultra-coreml/resolve/",
    "95eaa59a39d4394f047a4dc5cce480388a60d1b6"
);
const STAGING_DIR: &str = ".murmur-coreml-download-v1";
const PUBLISH_DIR: &str = ".murmur-coreml-publish-v1";
const LOCK_FILE: &str = ".murmur-coreml-download.lock";
/// Shorter than `model_download::IDLE_TIMEOUT` because a stall is retried here
/// without the user.
const IDLE: Duration = Duration::from_secs(60);
/// Automatic retries in a row that add no new bytes: 1+2+4+8+16 s of waiting.
const MAX_RETRIES: u32 = 5;
/// New bytes on disk that count as progress and restore the retry budget.
const PROGRESS_STEP: u64 = 256 * 1024;

#[derive(Clone, Deserialize)]
struct ModelFile {
    path: String,
    bytes: u64,
    sha256: String,
}

/// Smallest first: an upstream change shows up in the metadata files before
/// the encoder, nearly all of the download, is fetched.
fn manifest(model_name: &str) -> Vec<ModelFile> {
    serde_json::from_str(if model_name == COREML_ULTRA_MODEL_NAME {
        include_str!("coreml-ultra-model-manifest.json")
    } else {
        include_str!("coreml-model-manifest.json")
    })
    .expect("compiled Core ML model manifest")
}

fn staging_dir(cache: &Path) -> Option<PathBuf> {
    let folder = cache.file_name()?.to_str()?;
    Some(cache.with_file_name(match folder {
        // The name from before there was a second model.
        V3_CACHE_DIR_NAME => STAGING_DIR.to_string(),
        folder => format!("{STAGING_DIR}-{folder}"),
    }))
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum FetchError {
    Cancelled,
    /// The published model no longer matches the compiled manifest.
    SourceChanged,
    Failed(String),
}

impl From<PinnedError> for FetchError {
    fn from(error: PinnedError) -> Self {
        match error {
            PinnedError::Cancelled => Self::Cancelled,
            PinnedError::SourceChanged => Self::SourceChanged,
            PinnedError::Transient(message) | PinnedError::Fatal(message) => Self::Failed(message),
        }
    }
}

fn storage(error: io::Error) -> FetchError {
    FetchError::Failed(format!("Could not save the model: {error}"))
}

/// Same override FluidAudio honours. Contents are hash-checked either way.
fn registry() -> String {
    std::env::var("REGISTRY_URL")
        .or_else(|_| std::env::var("MODEL_REGISTRY_URL"))
        .unwrap_or_else(|_| "https://huggingface.co".to_string())
}

/// Make the Core ML cache complete and verified, downloading only what is missing.
pub(crate) async fn fetch(
    model_name: &str,
    cache: &Path,
    cancel: &Cancellation,
    progress: impl FnMut(u64, u64),
) -> Result<(), FetchError> {
    let repo = if model_name == COREML_ULTRA_MODEL_NAME {
        ULTRA_REPO
    } else {
        V3_REPO
    };
    Fetch {
        base: format!("{}/{repo}", registry()),
        files: manifest(model_name),
        cache,
        cancel,
        idle: IDLE,
        backoff: Duration::from_secs(1),
    }
    .run(progress)
    .await
}

/// One published file that is not part of a Core ML set.
pub(crate) struct SingleFile<'a> {
    pub repo: &'a str,
    pub name: &'a str,
    pub bytes: u64,
    pub sha256: &'a str,
}

/// Bring `partial` to a verified, complete copy of `file`, with the same
/// resume, retry and SHA-256 rules as the Core ML files.
pub(crate) async fn fetch_file(
    file: SingleFile<'_>,
    partial: &Path,
    cancel: &Cancellation,
    progress: impl FnMut(u64, u64),
) -> Result<(), FetchError> {
    fetch_file_from(&registry(), file, partial, cancel, progress).await
}

async fn fetch_file_from(
    registry: &str,
    file: SingleFile<'_>,
    partial: &Path,
    cancel: &Cancellation,
    mut progress: impl FnMut(u64, u64),
) -> Result<(), FetchError> {
    // The check below refuses links. People may keep the models folder on
    // another disk through one, so resolve the folder before starting.
    let (Some(folder), Some(name)) = (partial.parent(), partial.file_name()) else {
        return Err(storage(io::ErrorKind::InvalidInput.into()));
    };
    let partial = folder.canonicalize().map_err(storage)?.join(name);
    let expected = ModelFile {
        path: file.name.to_string(),
        bytes: file.bytes,
        sha256: file.sha256.to_string(),
    };
    Fetch {
        base: format!("{registry}/{}", file.repo),
        files: Vec::new(),
        cache: &partial,
        cancel,
        idle: IDLE,
        backoff: Duration::from_secs(1),
    }
    .download(&expected, &partial, |received| {
        progress(received, file.bytes)
    })
    .await
}

/// Bytes an interrupted install already holds, for the disk preflight.
pub(crate) fn retained_bytes(model_name: &str, cache: &Path) -> u64 {
    fn size(path: &Path) -> u64 {
        let Ok(entries) = fs::read_dir(path) else {
            return 0;
        };
        entries
            .flatten()
            .filter_map(|entry| Some((entry.path(), entry.metadata().ok()?)))
            .map(|(path, meta)| {
                if meta.is_dir() {
                    size(&path)
                } else {
                    meta.len()
                }
            })
            .sum()
    }
    let total = manifest(model_name).iter().map(|file| file.bytes).sum();
    staging_dir(cache)
        .map_or(0, |staging| size(&staging))
        .min(total)
}

/// Drop the staged copy once the model is installed or removed. Does nothing
/// when no resumable install ever ran, or when one is running now.
pub(crate) fn discard_staging(cache: &Path) {
    let Some(parent) = cache.parent() else { return };
    if !parent.join(LOCK_FILE).exists() {
        return;
    }
    if let Ok(_lock) = lock(parent) {
        let _ = fs::remove_dir_all(parent.join(PUBLISH_DIR));
        if let Some(staging) = staging_dir(cache) {
            let _ = fs::remove_dir_all(staging);
        }
    }
}

fn lock(parent: &Path) -> Result<fs::File, FetchError> {
    let file = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(parent.join(LOCK_FILE))
        .map_err(storage)?;
    file.try_lock().map_err(|_| {
        FetchError::Failed("Another copy of Murmur is downloading this model.".to_string())
    })?;
    Ok(file)
}

struct Fetch<'a> {
    base: String,
    files: Vec<ModelFile>,
    cache: &'a Path,
    cancel: &'a Cancellation,
    idle: Duration,
    backoff: Duration,
}

impl Fetch<'_> {
    async fn run(&self, mut progress: impl FnMut(u64, u64)) -> Result<(), FetchError> {
        let parent = self
            .cache
            .parent()
            .ok_or_else(|| FetchError::Failed("The Core ML model cache is unavailable.".into()))?;
        let staging = staging_dir(self.cache)
            .ok_or_else(|| FetchError::Failed("The Core ML model cache is unavailable.".into()))?;
        let verified = staging.join("files");
        let partials = staging.join("partial");
        fs::create_dir_all(&verified).map_err(storage)?;
        fs::create_dir_all(&partials).map_err(storage)?;
        let _lock = lock(parent)?;

        let total = self.files.iter().map(|file| file.bytes).sum();
        let (cache_complete, missing) = {
            let (files, cache, verified) = (
                self.files.clone(),
                self.cache.to_path_buf(),
                verified.clone(),
            );
            blocking(move || reuse(&files, &cache, &verified)).await?
        };
        let mut done = total - missing.iter().map(|file| file.bytes).sum::<u64>();
        progress(done, total);
        for file in &missing {
            let partial = partials.join(file.path.replace('/', "__"));
            self.download(file, &partial, |bytes| progress(done + bytes, total))
                .await?;
            place(&partial, &verified.join(&file.path)).map_err(storage)?;
            done += file.bytes;
        }
        if self.cancel.is_cancelled() {
            return Err(FetchError::Cancelled);
        }
        if cache_complete {
            return Ok(());
        }
        let (files, cache, next) = (
            self.files.clone(),
            self.cache.to_path_buf(),
            parent.join(PUBLISH_DIR),
        );
        blocking(move || publish(&files, &verified, &next, &cache)).await
    }

    /// Bring `partial` to a verified, complete copy of `file`.
    async fn download(
        &self,
        file: &ModelFile,
        partial: &Path,
        mut progress: impl FnMut(u64),
    ) -> Result<(), FetchError> {
        let url = format!("{}/{}", self.base, file.path);
        let length = || fs::metadata(partial).map_or(0, |meta| meta.len());
        let mut retries = 0;
        let mut best = length();
        let mut restarted = false;
        loop {
            let resumed = length() > 0;
            // An app killed between the last byte and the check leaves a full partial.
            if length() != file.bytes {
                let result = transfer_pinned(
                    &url,
                    partial,
                    file.bytes,
                    self.cancel,
                    self.idle,
                    &mut progress,
                )
                .await;
                match result {
                    Ok(()) => {}
                    Err(PinnedError::Transient(message)) => {
                        // Measured on disk, so a server that always starts
                        // over cannot keep earning new retries.
                        if length() >= best + PROGRESS_STEP {
                            best = length();
                            retries = 0;
                        }
                        if retries == MAX_RETRIES {
                            return Err(FetchError::Failed(message));
                        }
                        let wait = self.backoff * 2_u32.pow(retries);
                        retries += 1;
                        tracing::warn!(target: "system", retries, kept_bytes = length(), "coreml_download_retry");
                        tokio::select! {
                            biased;
                            _ = self.cancel.cancelled() => return Err(FetchError::Cancelled),
                            _ = tokio::time::sleep(wait) => continue,
                        }
                    }
                    Err(error) => return Err(error.into()),
                }
            }
            let (path, expected) = (partial.to_path_buf(), file.clone());
            if blocking(move || Ok(verify_partial(&path, &expected))).await? {
                return Ok(());
            }
            fs::remove_file(partial).map_err(storage)?;
            // One unbroken download that does not match is what the server
            // now publishes. A resumed one may only have a bad older half.
            if !resumed || restarted {
                return Err(FetchError::SourceChanged);
            }
            restarted = true;
            retries = 0;
            best = 0;
        }
    }
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, FetchError> + Send + 'static,
) -> Result<T, FetchError> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|_| FetchError::Failed("The Core ML model could not be prepared.".into()))?
}

fn verify_partial(partial: &Path, file: &ModelFile) -> bool {
    let (Some(parent), Some(name)) = (
        partial.parent(),
        partial.file_name().and_then(|name| name.to_str()),
    ) else {
        return false;
    };
    // Reach the disk before the name says "verified".
    fs::File::open(partial).is_ok_and(|open| open.sync_all().is_ok())
        && file_matches(parent, name, file.bytes, &file.sha256)
}

fn place(from: &Path, to: &Path) -> io::Result<()> {
    if let Some(parent) = to.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::rename(from, to)
}

/// Stage every file already on disk that still matches its hash, whether from
/// an interrupted run or an incomplete cache. Returns whether the cache itself
/// is complete, and the files left to download. Mismatches are fetched again.
fn reuse(
    files: &[ModelFile],
    cache: &Path,
    verified: &Path,
) -> Result<(bool, Vec<ModelFile>), FetchError> {
    let mut cache_complete = true;
    let mut missing = Vec::new();
    for file in files {
        let matches = |root: &Path| file_matches(root, &file.path, file.bytes, &file.sha256);
        let cached = matches(cache);
        cache_complete &= cached;
        if matches(verified) {
            continue;
        }
        let staged = verified.join(&file.path);
        let _ = fs::remove_file(&staged);
        if cached {
            let temporary = verified.join(".copy");
            // `fs::copy` clones on APFS, so this takes no time or space.
            fs::copy(cache.join(&file.path), &temporary).map_err(storage)?;
            place(&temporary, &staged).map_err(storage)?;
        } else {
            missing.push(file.clone());
        }
    }
    Ok((cache_complete, missing))
}

/// Build the complete folder beside the cache, then swap it in with one rename,
/// so a kill leaves either the old cache or the whole new one.
fn publish(
    files: &[ModelFile],
    verified: &Path,
    next: &Path,
    cache: &Path,
) -> Result<(), FetchError> {
    remove(next).map_err(storage)?;
    for file in files {
        let target = next.join(&file.path);
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).map_err(storage)?;
        }
        fs::copy(verified.join(&file.path), target).map_err(storage)?;
    }
    if fs::symlink_metadata(cache).is_ok() {
        if swap(next, cache).is_ok() {
            // `next` now holds the old incomplete cache.
            let _ = remove(next);
            return Ok(());
        }
        remove(cache).map_err(storage)?;
    }
    fs::rename(next, cache).map_err(storage)
}

fn remove(path: &Path) -> io::Result<()> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.is_dir() => fs::remove_dir_all(path),
        Ok(_) => fs::remove_file(path),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error),
    }
}

fn swap(one: &Path, other: &Path) -> io::Result<()> {
    use std::os::unix::ffi::OsStrExt;
    let name = |path: &Path| std::ffi::CString::new(path.as_os_str().as_bytes());
    let (one, other) = (name(one)?, name(other)?);
    // SAFETY: both arguments are NUL-terminated paths that outlive the call.
    if unsafe { libc::renamex_np(one.as_ptr(), other.as_ptr(), libc::RENAME_SWAP) } == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

/// Percent-step filter so a large download emits about 100 UI events.
pub(crate) fn percent_steps(mut emit: impl FnMut(u64, u64)) -> impl FnMut(u64, u64) {
    let mut last = None;
    move |received, total| {
        let percent = received * 100 / total.max(1);
        if last != Some(percent) {
            last = Some(percent);
            emit(received, total);
        }
    }
}

pub(crate) fn user_message(error: FetchError) -> String {
    match error {
        FetchError::Cancelled => model_download::CANCELLED.to_string(),
        FetchError::SourceChanged => "The Core ML model has changed upstream.".to_string(),
        FetchError::Failed(detail) => format!(
            "The Core ML download stopped. {}. Finished parts are kept: retry to continue, or choose Whisper Base or the CPU Parakeet fallback.",
            detail.trim_end_matches('.')
        ),
    }
}

/// The cache path as FluidAudio expects it.
pub(crate) fn cache(model_name: &str) -> Result<PathBuf, String> {
    crate::transcriber::coreml::model_dir(model_name)
        .ok_or_else(|| "Could not locate the Core ML model cache".to_string())
}

#[cfg(test)]
#[path = "coreml_fetch_tests.rs"]
mod tests;
