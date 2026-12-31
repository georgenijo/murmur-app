//! Opt-in private store of recent dictations, kept to improve accuracy.
//!
//! Each kept dictation is one 16 kHz WAV and one JSON file with the same stem.
//! The JSON is written last, so a reader treats a WAV without one as unfinished.
//! `scripts/retained_benchmark.py` may add `<stem>.reference`, the text a person
//! wrote for that clip; it expires and is deleted with the recording.
//! Everything stays in Murmur's own data folder, readable only by this user, for
//! [`RETENTION_MS`]. Nothing here is uploaded or logged beyond counts.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

use serde::Serialize;

use crate::state::WHISPER_SAMPLE_RATE;
use crate::MutexExt;

const FOLDER: &str = "kept-recordings";
const RETENTION_MS: u64 = 30 * 24 * 60 * 60 * 1_000;
/// Oldest recordings go first above this. About 17 hours of speech.
const MAX_BYTES: u64 = 2 * 1024 * 1024 * 1024;
/// Shorter clips are misfires; longer ones are not dictation.
const MIN_SAMPLES: usize = WHISPER_SAMPLE_RATE as usize / 2;
const MAX_SAMPLES: usize = WHISPER_SAMPLE_RATE as usize * 10 * 60;

/// Serializes writes, expiry and "delete all", so a dictation that finishes
/// during a wipe cannot leave its recording behind.
static STORE: Mutex<()> = Mutex::new(());
/// Counts "delete all" requests. A dictation delivered before one is not kept.
static WIPES: AtomicU64 = AtomicU64::new(0);

pub(crate) fn wipes() -> u64 {
    WIPES.load(Ordering::SeqCst)
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct KeptDictation {
    pub(crate) recording_id: u64,
    pub(crate) model_id: String,
    pub(crate) language: String,
    /// What the model heard, before any cleanup.
    pub(crate) raw_text: String,
    /// What Murmur delivered.
    pub(crate) text: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Record<'a> {
    schema_version: u32,
    created_at_ms: u64,
    duration_ms: u64,
    #[serde(flatten)]
    dictation: &'a KeptDictation,
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct KeptRecordingsSummary {
    pub(crate) count: usize,
    pub(crate) bytes: u64,
}

pub(crate) fn root(app_data: &Path) -> PathBuf {
    app_data.join(FOLDER)
}

pub(crate) fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_millis() as u64)
}

/// `still_wanted` runs under the store lock: turning the setting off, or wiping,
/// before this write starts means nothing is written.
pub(crate) fn keep(
    root: &Path,
    samples: &[f32],
    dictation: &KeptDictation,
    now_ms: u64,
    still_wanted: impl FnOnce() -> bool,
) -> Result<bool, String> {
    let _store = STORE.lock_or_recover();
    if !(MIN_SAMPLES..=MAX_SAMPLES).contains(&samples.len())
        || dictation.raw_text.trim().is_empty()
        || !still_wanted()
    {
        return Ok(false);
    }
    prepare_folder(root)?;
    let stem = format!("{now_ms}-{}", dictation.recording_id);
    let audio = root.join(format!("{stem}.wav"));
    let result = (|| {
        create_private(&audio)?;
        crate::file_output::write_wav(&audio, samples)?;
        let record = Record {
            schema_version: 1,
            created_at_ms: now_ms,
            duration_ms: samples.len() as u64 * 1_000 / u64::from(WHISPER_SAMPLE_RATE),
            dictation,
        };
        let json = serde_json::to_vec(&record).map_err(|_| "encode failed".to_string())?;
        let partial = root.join(format!("{stem}.partial"));
        create_private(&partial)?;
        fs::write(&partial, json).map_err(io_error)?;
        fs::rename(&partial, root.join(format!("{stem}.json"))).map_err(io_error)
    })();
    if result.is_err() {
        for extension in ["wav", "partial", "json"] {
            let _ = fs::remove_file(root.join(format!("{stem}.{extension}")));
        }
    }
    result.map(|()| true)
}

/// Delete what is past its 30 days, then the oldest above the size limit. This
/// runs whether or not the setting is on: pausing does not extend the 30 days.
pub(crate) fn expire(root: &Path, now_ms: u64) -> usize {
    expire_to(root, now_ms, MAX_BYTES)
}

fn expire_to(root: &Path, now_ms: u64, max_bytes: u64) -> usize {
    let _store = STORE.lock_or_recover();
    let mut files = stored_files(root);
    files.sort_by_key(|file| std::cmp::Reverse(file.created_at_ms));
    // The newest moment that no longer fits. Everything from then or earlier
    // goes, so a recording never loses its audio but keeps its text.
    let mut kept_bytes = 0;
    let too_much = files
        .iter()
        .find(|file| {
            kept_bytes += file.bytes;
            kept_bytes > max_bytes
        })
        .map(|file| file.created_at_ms);
    files
        .iter()
        .filter(|file| {
            now_ms.saturating_sub(file.created_at_ms) >= RETENTION_MS
                || too_much.is_some_and(|cutoff| file.created_at_ms <= cutoff)
        })
        .filter(|file| fs::remove_file(&file.path).is_ok())
        .count()
}

pub(crate) fn summary(root: &Path) -> KeptRecordingsSummary {
    let _store = STORE.lock_or_recover();
    let files = stored_files(root);
    KeptRecordingsSummary {
        count: files
            .iter()
            .filter(|file| file.path.extension().is_some_and(|ext| ext == "json"))
            .count(),
        bytes: files.iter().map(|file| file.bytes).sum(),
    }
}

pub(crate) fn delete_all(root: &Path) -> Result<(), String> {
    let _store = STORE.lock_or_recover();
    WIPES.fetch_add(1, Ordering::SeqCst);
    for file in stored_files(root) {
        fs::remove_file(&file.path).map_err(io_error)?;
    }
    Ok(())
}

struct StoredFile {
    path: PathBuf,
    created_at_ms: u64,
    bytes: u64,
}

/// Only files this store named (`<ms>-<id>.<ext>`); anything else is left alone.
fn stored_files(root: &Path) -> Vec<StoredFile> {
    let Ok(entries) = fs::read_dir(root) else {
        return Vec::new();
    };
    entries
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            if !matches!(
                path.extension()?.to_str()?,
                "wav" | "json" | "partial" | "reference"
            ) {
                return None;
            }
            let (created_at_ms, recording_id) = path.file_stem()?.to_str()?.split_once('-')?;
            recording_id.parse::<u64>().ok()?;
            let created_at_ms = created_at_ms.parse().ok()?;
            let metadata = entry.metadata().ok()?;
            metadata.is_file().then_some(StoredFile {
                path,
                created_at_ms,
                bytes: metadata.len(),
            })
        })
        .collect()
}

fn prepare_folder(root: &Path) -> Result<(), String> {
    fs::create_dir_all(root).map_err(io_error)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(root, fs::Permissions::from_mode(0o700)).map_err(io_error)?;
    }
    Ok(())
}

/// Create the file empty and private before any speech is written to it.
fn create_private(path: &Path) -> Result<(), String> {
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options.open(path).map(|_| ()).map_err(io_error)
}

/// The kind only: an I/O error's own text can carry the path.
fn io_error(error: std::io::Error) -> String {
    format!("recording store error: {:?}", error.kind())
}

/// True while macOS says a password field, or an app such as a terminal with
/// secure entry on, is taking the keyboard.
pub(crate) fn secure_input_active() -> bool {
    #[cfg(target_os = "macos")]
    {
        #[link(name = "Carbon", kind = "framework")]
        extern "C" {
            fn IsSecureEventInputEnabled() -> u8;
        }
        // SAFETY: takes no arguments and only reads window-server state.
        unsafe { IsSecureEventInputEnabled() != 0 }
    }
    #[cfg(not(target_os = "macos"))]
    {
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const DAY_MS: u64 = 24 * 60 * 60 * 1_000;

    fn dictation(recording_id: u64) -> KeptDictation {
        KeptDictation {
            recording_id,
            model_id: "test-model".into(),
            language: "en".into(),
            raw_text: "open tail scale".into(),
            text: "Open Tailscale.".into(),
        }
    }

    fn second() -> Vec<f32> {
        vec![0.1; WHISPER_SAMPLE_RATE as usize]
    }

    #[test]
    fn keeps_audio_and_both_texts_privately() {
        let temp = tempfile::tempdir().unwrap();
        let root = root(temp.path());
        assert!(keep(&root, &second(), &dictation(7), 1_000, || true).unwrap());

        let audio = hound::WavReader::open(root.join("1000-7.wav")).unwrap();
        assert_eq!(audio.len() as usize, second().len());
        let record: serde_json::Value =
            serde_json::from_slice(&fs::read(root.join("1000-7.json")).unwrap()).unwrap();
        assert_eq!(record["rawText"], "open tail scale");
        assert_eq!(record["text"], "Open Tailscale.");
        assert_eq!(record["durationMs"], 1_000);
        assert_eq!(summary(&root).count, 1);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = |path: &Path| fs::metadata(path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode(&root), 0o700);
            assert_eq!(mode(&root.join("1000-7.wav")), 0o600);
            assert_eq!(mode(&root.join("1000-7.json")), 0o600);
        }
    }

    #[test]
    fn writes_nothing_when_turned_off_too_short_or_empty() {
        let temp = tempfile::tempdir().unwrap();
        let root = root(temp.path());
        assert!(!keep(&root, &second(), &dictation(1), 1, || false).unwrap());
        assert!(!keep(&root, &[0.1; 100], &dictation(1), 1, || true).unwrap());
        let silent = KeptDictation {
            raw_text: " ".into(),
            ..dictation(1)
        };
        assert!(!keep(&root, &second(), &silent, 1, || true).unwrap());
        assert!(!root.exists());
    }

    #[test]
    fn expires_after_thirty_days_and_above_the_size_limit() {
        let temp = tempfile::tempdir().unwrap();
        let root = root(temp.path());
        for day in 0..3 {
            keep(&root, &second(), &dictation(day), day * DAY_MS, || true).unwrap();
        }
        assert_eq!(expire(&root, 30 * DAY_MS - 1), 0);
        assert_eq!(expire(&root, 30 * DAY_MS), 2);
        assert_eq!(summary(&root).count, 2);

        // Room for everything except one byte: the older pair goes whole.
        let bytes = summary(&root).bytes;
        assert_eq!(expire_to(&root, 3 * DAY_MS, bytes), 0);
        assert_eq!(expire_to(&root, 3 * DAY_MS, bytes - 1), 2);
        for extension in ["wav", "json"] {
            assert!(root.join(format!("{}-2.{extension}", 2 * DAY_MS)).exists());
        }
        assert_eq!(summary(&root).count, 1);
    }

    #[test]
    fn delete_all_leaves_files_it_did_not_name() {
        let temp = tempfile::tempdir().unwrap();
        let root = root(temp.path());
        keep(&root, &second(), &dictation(1), 5, || true).unwrap();
        fs::write(root.join("notes.json"), "mine").unwrap();
        delete_all(&root).unwrap();
        assert_eq!(summary(&root), KeptRecordingsSummary::default());
        assert!(root.join("notes.json").exists());
    }

    #[test]
    fn a_benchmark_reference_is_erased_with_its_recording() {
        let temp = tempfile::tempdir().unwrap();
        let root = root(temp.path());
        let add = |id: u64, at: u64| {
            keep(&root, &second(), &dictation(id), at, || true).unwrap();
            let reference = root.join(format!("{at}-{id}.reference"));
            fs::write(&reference, "{}").unwrap();
            reference
        };
        let old = add(1, 0);
        let recent = add(2, DAY_MS);
        assert_eq!(summary(&root).count, 2);
        assert_eq!(expire(&root, 30 * DAY_MS), 3);
        assert!(!old.exists());
        assert!(recent.exists());
        delete_all(&root).unwrap();
        assert!(!recent.exists());
    }

    #[test]
    fn errors_do_not_carry_the_path() {
        let temp = tempfile::tempdir().unwrap();
        let blocked = temp.path().join("private-name");
        fs::write(&blocked, "").unwrap();
        let error = keep(&blocked, &second(), &dictation(1), 5, || true).unwrap_err();
        assert!(!error.contains("private-name"), "{error}");
    }
}
