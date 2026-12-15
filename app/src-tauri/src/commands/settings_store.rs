//! Durable, host-owned home for frontend persistence blobs.
//!
//! The frontend owns the settings, history, statistics, and theme-library schemas and their
//! migration rules. This module validates only each bounded JSON container,
//! then publishes it atomically in the per-bundle app data directory. The
//! durable files survive WKWebView storage eviction and a manual reinstall;
//! localStorage remains a synchronous frontend cache.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use tauri::{Emitter, Manager};

use crate::MutexExt;

#[derive(Clone, Copy)]
enum JsonShape {
    Object,
    Array,
}

#[derive(Clone, Copy)]
struct BlobSpec {
    label: &'static str,
    file_name: &'static str,
    max_bytes: usize,
    shape: JsonShape,
}

const SETTINGS: BlobSpec = BlobSpec {
    label: "Settings",
    file_name: "settings.json",
    max_bytes: 1024 * 1024,
    shape: JsonShape::Object,
};

// History is capped at 200 entries in the frontend, but imported-file
// transcripts can be substantially larger than the settings object.
const HISTORY: BlobSpec = BlobSpec {
    label: "History",
    file_name: "history.json",
    max_bytes: 8 * 1024 * 1024,
    shape: JsonShape::Array,
};

const HISTORY_TRASH: BlobSpec = BlobSpec {
    label: "Dictation Trash",
    file_name: "history-trash.json",
    max_bytes: 64 * 1024 * 1024,
    shape: JsonShape::Array,
};

const HISTORY_STAGED: BlobSpec = BlobSpec {
    file_name: ".history.pending.json",
    ..HISTORY
};
const HISTORY_TRASH_STAGED: BlobSpec = BlobSpec {
    file_name: ".history-trash.pending.json",
    ..HISTORY_TRASH
};
const HISTORY_COMMIT: BlobSpec = BlobSpec {
    label: "History commit",
    file_name: ".history-commit",
    max_bytes: 2,
    shape: JsonShape::Object,
};

const STATS: BlobSpec = BlobSpec {
    label: "Statistics",
    file_name: "stats.json",
    max_bytes: 1024 * 1024,
    shape: JsonShape::Object,
};

const THEME_LIBRARY: BlobSpec = BlobSpec {
    label: "Theme library",
    file_name: "theme-library.json",
    max_bytes: 1024 * 1024,
    shape: JsonShape::Object,
};

const MAIN_WINDOW_LABEL: &str = "main";

fn require_main_window(label: &str) -> Result<(), String> {
    if label == MAIN_WINDOW_LABEL {
        Ok(())
    } else {
        Err("Theme library access is only available from the main window.".to_string())
    }
}

/// Serializes writers across every window and blob. Each file has its own temp
/// sibling, while one lock keeps publish/delete ordering deterministic.
static WRITE_LOCK: Mutex<()> = Mutex::new(());

fn blob_path(dir: &Path, spec: BlobSpec) -> PathBuf {
    dir.join(spec.file_name)
}

/// Temp sibling used for atomic publish. It stays in the destination directory
/// so the rename cannot cross filesystems.
fn temp_path_for(path: &Path) -> PathBuf {
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("data.json");
    path.with_file_name(format!(".{name}.murmur-tmp"))
}

struct JsonRootShapeVisitor {
    expected: JsonShape,
}

impl<'de> serde::de::Visitor<'de> for JsonRootShapeVisitor {
    type Value = bool;

    fn expecting(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("a JSON value")
    }

    fn visit_bool<E>(self, _: bool) -> Result<Self::Value, E> {
        Ok(false)
    }

    fn visit_i64<E>(self, _: i64) -> Result<Self::Value, E> {
        Ok(false)
    }

    fn visit_u64<E>(self, _: u64) -> Result<Self::Value, E> {
        Ok(false)
    }

    fn visit_f64<E>(self, _: f64) -> Result<Self::Value, E> {
        Ok(false)
    }

    fn visit_str<E>(self, _: &str) -> Result<Self::Value, E> {
        Ok(false)
    }

    fn visit_unit<E>(self) -> Result<Self::Value, E> {
        Ok(false)
    }

    fn visit_none<E>(self) -> Result<Self::Value, E> {
        Ok(false)
    }

    fn visit_seq<A>(self, mut seq: A) -> Result<Self::Value, A::Error>
    where
        A: serde::de::SeqAccess<'de>,
    {
        while seq.next_element::<serde::de::IgnoredAny>()?.is_some() {}
        Ok(matches!(self.expected, JsonShape::Array))
    }

    fn visit_map<A>(self, mut map: A) -> Result<Self::Value, A::Error>
    where
        A: serde::de::MapAccess<'de>,
    {
        while map
            .next_entry::<serde::de::IgnoredAny, serde::de::IgnoredAny>()?
            .is_some()
        {}
        Ok(matches!(self.expected, JsonShape::Object))
    }
}

fn validate_blob(spec: BlobSpec, blob: &str) -> Result<(), String> {
    if blob.len() > spec.max_bytes {
        return Err(format!(
            "{} blob is too large ({} bytes, limit {})",
            spec.label,
            blob.len(),
            spec.max_bytes
        ));
    }
    let mut deserializer = serde_json::Deserializer::from_str(blob);
    let valid_shape = serde::Deserializer::deserialize_any(
        &mut deserializer,
        JsonRootShapeVisitor {
            expected: spec.shape,
        },
    )
    .and_then(|valid| {
        deserializer.end()?;
        Ok(valid)
    })
    .map_err(|error| {
        format!(
            "{} blob is not valid JSON at line {}, column {}",
            spec.label,
            error.line(),
            error.column()
        )
    })?;
    if valid_shape {
        Ok(())
    } else {
        let expected = match spec.shape {
            JsonShape::Object => "object",
            JsonShape::Array => "array",
        };
        Err(format!("{} blob must be a JSON {expected}", spec.label))
    }
}

/// Preserve rejected content as local evidence rather than deleting it. Log
/// only the file kind and rejection reason, never any user content.
fn quarantine(path: &Path, spec: BlobSpec, reason: &str) {
    let seconds = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs())
        .unwrap_or(0);
    let target = path.with_file_name(format!("{}.corrupt-{seconds}", spec.file_name));
    match std::fs::rename(path, &target) {
        Ok(()) => tracing::warn!(
            target: "system",
            store = spec.label,
            reason,
            "durable data file quarantined"
        ),
        Err(e) => tracing::warn!(
            target: "system",
            store = spec.label,
            reason,
            "failed to quarantine durable data file: {e}"
        ),
    }
}

/// What a file looked like when it was read: enough to tell whether the path
/// still names the same file before a quarantine renames it.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
struct FileIdentity {
    len: u64,
    modified: Option<std::time::SystemTime>,
    inode: Option<u64>,
}

fn file_identity(metadata: &std::fs::Metadata) -> FileIdentity {
    #[cfg(unix)]
    let inode = {
        use std::os::unix::fs::MetadataExt;
        Some(metadata.ino())
    };
    #[cfg(not(unix))]
    let inode = None;
    FileIdentity {
        len: metadata.len(),
        modified: metadata.modified().ok(),
        inode,
    }
}

enum Inspected {
    Missing,
    Valid(String),
    /// The file is unusable. `identity` is the file that was rejected.
    Rejected {
        reason: String,
        identity: FileIdentity,
    },
}

/// Read and validate without renaming anything.
fn inspect_blob(dir: &Path, spec: BlobSpec) -> Result<Inspected, String> {
    let path = blob_path(dir, spec);
    let metadata = match std::fs::metadata(&path) {
        Ok(metadata) => metadata,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Inspected::Missing),
        Err(e) => return Err(format!("Failed to read {}: {e}", spec.label)),
    };
    let identity = file_identity(&metadata);
    if metadata.len() > spec.max_bytes as u64 {
        return Ok(Inspected::Rejected {
            reason: "over the size ceiling".into(),
            identity,
        });
    }

    let bytes = match std::fs::read(&path) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Inspected::Missing),
        Err(e) => return Err(format!("Failed to read {}: {e}", spec.label)),
    };
    let contents = match String::from_utf8(bytes) {
        Ok(contents) => contents,
        Err(_) => {
            return Ok(Inspected::Rejected {
                reason: "not valid UTF-8".into(),
                identity,
            })
        }
    };
    match validate_blob(spec, &contents) {
        Ok(()) => Ok(Inspected::Valid(contents)),
        Err(reason) => Ok(Inspected::Rejected { reason, identity }),
    }
}

/// `Ok(None)` means no usable durable copy exists, so the frontend may migrate
/// its localStorage cache. `Err` is reserved for filesystem failures.
fn read_blob(dir: &Path, spec: BlobSpec) -> Result<Option<String>, String> {
    match inspect_blob(dir, spec)? {
        Inspected::Missing => Ok(None),
        Inspected::Valid(contents) => Ok(Some(contents)),
        Inspected::Rejected { reason, .. } => {
            quarantine(&blob_path(dir, spec), spec, &reason);
            Ok(None)
        }
    }
}

fn write_blob(dir: &Path, spec: BlobSpec, blob: &str) -> Result<(), String> {
    let _guard = WRITE_LOCK.lock_or_recover();
    write_blob_locked(dir, spec, blob)
}

/// Caller holds WRITE_LOCK, including any read/merge preceding this publish.
fn write_blob_locked(dir: &Path, spec: BlobSpec, blob: &str) -> Result<(), String> {
    validate_blob(spec, blob)?;
    std::fs::create_dir_all(dir)
        .map_err(|e| format!("Failed to create durable data directory: {e}"))?;

    let path = blob_path(dir, spec);
    let temp = temp_path_for(&path);
    if let Err(e) = std::fs::write(&temp, blob) {
        let _ = std::fs::remove_file(&temp);
        return Err(format!("Failed to write {}: {e}", spec.label));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Err(e) = std::fs::set_permissions(&temp, std::fs::Permissions::from_mode(0o600)) {
            let _ = std::fs::remove_file(&temp);
            return Err(format!("Failed to protect {}: {e}", spec.label));
        }
    }
    if let Err(e) = std::fs::rename(&temp, &path) {
        let _ = std::fs::remove_file(&temp);
        return Err(format!("Failed to publish {}: {e}", spec.label));
    }
    Ok(())
}

fn delete_blob(dir: &Path, spec: BlobSpec) -> Result<(), String> {
    let _guard = WRITE_LOCK.lock_or_recover();
    delete_blob_locked(dir, spec)
}

fn delete_blob_locked(dir: &Path, spec: BlobSpec) -> Result<(), String> {
    match std::fs::remove_file(blob_path(dir, spec)) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("Failed to clear {}: {e}", spec.label)),
    }
}

fn clear_rejected_history(dir: &Path, spec: BlobSpec) -> Result<(), String> {
    let prefix = format!("{}.corrupt-", spec.file_name);
    for entry in
        std::fs::read_dir(dir).map_err(|e| format!("Could not find {} copies: {e}", spec.label))?
    {
        let entry = entry.map_err(|e| format!("Could not find {} copies: {e}", spec.label))?;
        if entry.file_name().to_string_lossy().starts_with(&prefix) {
            std::fs::remove_file(entry.path())
                .map_err(|e| format!("Could not clear a rejected {} copy: {e}", spec.label))?;
        }
    }
    Ok(())
}

// Both files are staged before the commit marker is published. A crash
// between renames is completed by the next history read or write. The
// active file keeps its legacy schema and contains no trashed entries.
fn finish_history_commit(dir: &Path) -> Result<(), String> {
    let committed = blob_path(dir, HISTORY_COMMIT)
        .try_exists()
        .map_err(|e| format!("Could not check the pending history commit: {e}"))?;
    for (staged, live) in [
        (HISTORY_TRASH_STAGED, HISTORY_TRASH),
        (HISTORY_STAGED, HISTORY),
    ] {
        if !committed {
            delete_blob_locked(dir, staged)?;
        } else {
            match std::fs::rename(blob_path(dir, staged), blob_path(dir, live)) {
                Ok(()) => {}
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => return Err(format!("Could not publish {}: {e}", live.label)),
            }
        }
    }
    if committed {
        delete_blob_locked(dir, HISTORY_COMMIT)?;
    }
    Ok(())
}

fn commit_history_blobs(dir: &Path, history: &str, trash: &str) -> Result<(), String> {
    let _guard = WRITE_LOCK.lock_or_recover();
    finish_history_commit(dir)?;
    if let Err(error) = write_blob_locked(dir, HISTORY_STAGED, history)
        .and_then(|_| write_blob_locked(dir, HISTORY_TRASH_STAGED, trash))
        .and_then(|_| write_blob_locked(dir, HISTORY_COMMIT, "{}"))
    {
        let _ = finish_history_commit(dir);
        return Err(error);
    }
    finish_history_commit(dir)?;
    if history == "[]" && trash == "[]" {
        clear_rejected_history(dir, HISTORY)?;
        clear_rejected_history(dir, HISTORY_TRASH)?;
    }
    Ok(())
}

async fn load_history_blob_off_main(
    app: tauri::AppHandle,
    spec: BlobSpec,
) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = data_dir(&app)?;
        let _guard = WRITE_LOCK.lock_or_recover();
        finish_history_commit(&dir)?;
        read_blob(&dir, spec)
    })
    .await
    .map_err(|_| format!("{} could not be read.", spec.label))?
}

fn mutate_history_blob(dir: &Path, spec: BlobSpec, blob: Option<&str>) -> Result<(), String> {
    let _guard = WRITE_LOCK.lock_or_recover();
    finish_history_commit(dir)?;
    match blob {
        Some(blob) => write_blob_locked(dir, spec, blob),
        None => {
            delete_blob_locked(dir, spec)?;
            clear_rejected_history(dir, spec)
        }
    }
}

/// The per-bundle app data directory that owns every durable host-written
/// file. Shared so non-command hosts (the capture backend memo) publish beside
/// `settings.json` instead of resolving their own directory.
pub(crate) fn data_dir<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Result<PathBuf, String> {
    // Test builds: once a test has installed a sandbox, every resolution lands in it (a mock
    // app's own data directory is under the real user's `Application Support`) and is recorded.
    #[cfg(test)]
    if let Some(dir) = test_data_dir::sandbox() {
        return Ok(test_data_dir::returned(dir));
    }
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Durable data directory unavailable: {e}"))?;
    std::fs::create_dir_all(&dir)
        .map_err(|e| format!("Failed to create durable data directory: {e}"))?;
    #[cfg(test)]
    let dir = test_data_dir::returned(dir);
    Ok(dir)
}

/// Test-only data-directory sandbox. A test that runs code which resolves the durable data
/// directory through a mock app (the Live Words ticker task reads `settings.json`) installs it
/// first, so that read, and the quarantine a bad file would get, stay in a temporary directory.
/// Process-global and never uninstalled: a detached task can outlive the test that started it,
/// and must not fall back to the real directory when the test ends.
#[cfg(test)]
pub(crate) mod test_data_dir {
    use super::*;

    static SANDBOX: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();
    static RETURNED: Mutex<Vec<PathBuf>> = Mutex::new(Vec::new());

    /// The sandbox, created on first use and installed for the rest of the process.
    pub(crate) fn install() -> PathBuf {
        SANDBOX
            .get_or_init(|| {
                // One fixed directory (the tests only read it, so processes share it and
                // nothing accumulates per run).
                let dir = std::env::temp_dir().join("murmur-test-data-dir");
                std::fs::create_dir_all(&dir).expect("the test data directory");
                dir
            })
            .clone()
    }

    /// The installed sandbox, if any. Not a record: a record of this constant would hold
    /// whatever `data_dir` did.
    pub(super) fn sandbox() -> Option<PathBuf> {
        SANDBOX.get().cloned()
    }

    /// Record the path `data_dir` is about to return, on either exit (the sandbox or the
    /// real directory), and hand it back unchanged.
    pub(super) fn returned(dir: PathBuf) -> PathBuf {
        RETURNED.lock_or_recover().push(dir.clone());
        dir
    }

    /// Every path `data_dir` returned since the last call.
    pub(crate) fn take_returned() -> Vec<PathBuf> {
        std::mem::take(&mut *RETURNED.lock_or_recover())
    }
}

/// Runs between a rejected read and the quarantine decision, so a test can
/// publish a fresh file in exactly that window.
#[cfg(test)]
static BEFORE_QUARANTINE: Mutex<Option<Box<dyn Fn() + Send>>> = Mutex::new(None);

/// Read and validate without holding the writer lock, so a main-thread save
/// never waits behind a large background read. Only a rejected file takes the
/// lock, and only to quarantine it: a corrupt file is quarantined by renaming
/// its path, so a read that raced a concurrent publish must not rename the
/// fresh file. Under the lock the path is checked against the identity of the
/// rejected file, and a path that changed is read again under the lock.
fn read_blob_serialized(dir: &Path, spec: BlobSpec) -> Result<Option<String>, String> {
    let (reason, rejected) = match inspect_blob(dir, spec)? {
        Inspected::Missing => return Ok(None),
        Inspected::Valid(contents) => return Ok(Some(contents)),
        Inspected::Rejected { reason, identity } => (reason, identity),
    };
    #[cfg(test)]
    if let Some(hook) = BEFORE_QUARANTINE.lock_or_recover().as_ref() {
        hook();
    }
    let _guard = WRITE_LOCK.lock_or_recover();
    let path = blob_path(dir, spec);
    match std::fs::metadata(&path) {
        Ok(current) if file_identity(&current) == rejected => {
            quarantine(&path, spec, &reason);
            Ok(None)
        }
        // Replaced or removed since it was rejected: the writers are excluded
        // now, so one locked read gives the authoritative answer.
        _ => read_blob(dir, spec),
    }
}

/// Run a durable-blob load off the main thread. Settings, history and stats are
/// read by several windows at launch, and a large history file must not stall
/// the first frame.
async fn load_blob_off_main(
    app: tauri::AppHandle,
    spec: BlobSpec,
) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || read_blob_serialized(&data_dir(&app)?, spec))
        .await
        .map_err(|_| format!("{} could not be read.", spec.label))?
}

/// Synchronous settings read for startup code that already runs before the
/// first frame is requested (see `launch::prepare`).
pub(crate) fn read_settings_blob<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
) -> Result<Option<String>, String> {
    read_blob_serialized(&data_dir(app)?, SETTINGS)
}

#[tauri::command]
pub async fn load_settings_blob(app: tauri::AppHandle) -> Result<Option<String>, String> {
    load_blob_off_main(app, SETTINGS).await
}

#[tauri::command]
pub fn save_settings_blob(app: tauri::AppHandle, blob: String) -> Result<(), String> {
    // Conservatively revoke passive input resolution for every persisted
    // settings update, including device/Smart Auto edits that do not change HAL topology.
    crate::audio::prepare::configuration_changed();
    write_blob(&data_dir(&app)?, SETTINGS, &blob)?;
    notify_settings_committed(&app, &blob);
    Ok(())
}

fn notify_settings_committed(app: &tauri::AppHandle, blob: &str) {
    // Hidden WKWebViews can observe settings-changed before their localStorage
    // cache updates. Notify only after the authoritative file was committed.
    let enabled = serde_json::from_str::<serde_json::Value>(blob)
        .ok()
        .and_then(|value| value.get("overlayLiveWords").and_then(|v| v.as_bool()))
        .unwrap_or(true);
    let _ = app.emit_to("dictation-preview", "live-words-consent-persisted", enabled);
    // The floating pill shows words in the overlay itself; an opt-out must
    // clear them at once, as it does for the Live Words window.
    let _ = app.emit_to("overlay", "live-words-consent-persisted", enabled);
    if enabled {
        // Live Words turned on during a recording whose window was skipped.
        crate::commands::dictation_preview::ensure_window_after_consent(app);
    }
    let _ = app.emit_to("overlay", "overlay-settings-persisted", ());
}

#[derive(Clone, Copy, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum OverlaySettingField {
    AutoPaste,
    Disabled,
}

impl OverlaySettingField {
    fn key(self) -> &'static str {
        match self {
            Self::AutoPaste => "autoPaste",
            Self::Disabled => "disabled",
        }
    }
}

fn require_overlay_owner(label: &str) -> Result<(), String> {
    if label == "overlay" {
        Ok(())
    } else {
        Err("Quick settings are owned by the overlay window".into())
    }
}

fn patch_owned_setting(
    dir: &Path,
    field: OverlaySettingField,
    value: bool,
) -> Result<String, String> {
    let _guard = WRITE_LOCK.lock_or_recover();
    let blob = read_blob(dir, SETTINGS)?.ok_or("No durable settings snapshot is available")?;
    let mut settings: serde_json::Value =
        serde_json::from_str(&blob).map_err(|_| "Durable settings could not be decoded")?;
    settings
        .as_object_mut()
        .ok_or("Durable settings must be an object")?
        .insert(field.key().into(), serde_json::Value::Bool(value));
    let committed =
        serde_json::to_string(&settings).map_err(|_| "Settings could not be encoded")?;
    write_blob_locked(dir, SETTINGS, &committed)?;
    Ok(committed)
}

/// Never accept a retained full snapshot from a quick control. Merge its one
/// owned field into the latest document under the same lock as full writers.
#[tauri::command]
pub fn patch_overlay_setting(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    field: OverlaySettingField,
    value: bool,
) -> Result<String, String> {
    require_overlay_owner(window.label())?;
    let committed = patch_owned_setting(&data_dir(&app)?, field, value)?;
    notify_settings_committed(&app, &committed);
    let _ = app.emit_to(
        "main",
        "overlay-owned-setting-committed",
        serde_json::json!({ "field": field.key(), "value": value }),
    );
    Ok(committed)
}

#[tauri::command]
pub async fn load_history_blob(app: tauri::AppHandle) -> Result<Option<String>, String> {
    load_history_blob_off_main(app, HISTORY).await
}

async fn mutate_history_off_main(
    app: tauri::AppHandle,
    spec: BlobSpec,
    blob: Option<String>,
) -> Result<(), String> {
    let dir = data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || mutate_history_blob(&dir, spec, blob.as_deref()))
        .await
        .map_err(|_| format!("{} could not be updated.", spec.label))?
}

#[tauri::command]
pub async fn save_history_blob(app: tauri::AppHandle, blob: String) -> Result<(), String> {
    mutate_history_off_main(app, HISTORY, Some(blob)).await
}

#[tauri::command]
pub async fn clear_history_blob(app: tauri::AppHandle) -> Result<(), String> {
    mutate_history_off_main(app, HISTORY, None).await
}

#[tauri::command]
pub async fn load_history_trash_blob(app: tauri::AppHandle) -> Result<Option<String>, String> {
    load_history_blob_off_main(app, HISTORY_TRASH).await
}

#[tauri::command]
pub async fn save_history_trash_blob(app: tauri::AppHandle, blob: String) -> Result<(), String> {
    mutate_history_off_main(app, HISTORY_TRASH, Some(blob)).await
}

#[tauri::command]
pub async fn clear_history_trash_blob(app: tauri::AppHandle) -> Result<(), String> {
    mutate_history_off_main(app, HISTORY_TRASH, None).await
}

#[tauri::command]
pub async fn commit_history(
    app: tauri::AppHandle,
    history: String,
    trash: String,
) -> Result<(), String> {
    let dir = data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || commit_history_blobs(&dir, &history, &trash))
        .await
        .map_err(|_| "Could not save dictation history and Trash.".to_string())?
}

#[tauri::command]
pub async fn load_stats_blob(app: tauri::AppHandle) -> Result<Option<String>, String> {
    load_blob_off_main(app, STATS).await
}

#[tauri::command]
pub fn save_stats_blob(app: tauri::AppHandle, blob: String) -> Result<(), String> {
    write_blob(&data_dir(&app)?, STATS, &blob)
}

#[tauri::command]
pub fn clear_stats_blob(app: tauri::AppHandle) -> Result<(), String> {
    delete_blob(&data_dir(&app)?, STATS)
}

#[tauri::command]
pub fn load_theme_library_blob(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
) -> Result<Option<String>, String> {
    require_main_window(window.label())?;
    read_blob(&data_dir(&app)?, THEME_LIBRARY)
}

#[tauri::command]
pub fn save_theme_library_blob(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    blob: String,
) -> Result<(), String> {
    require_main_window(window.label())?;
    write_blob(&data_dir(&app)?, THEME_LIBRARY, &blob)
}

#[tauri::command]
pub fn clear_theme_library_blob(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
) -> Result<(), String> {
    require_main_window(window.label())?;
    delete_blob(&data_dir(&app)?, THEME_LIBRARY)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "murmur_durable_store_test_{}_{}",
            std::process::id(),
            tag
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn entries(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(dir)
            .unwrap()
            .filter_map(|entry| entry.ok())
            .map(|entry| entry.file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    #[test]
    fn owned_patches_preserve_revoked_consent_and_concurrent_fields() {
        let dir = temp_dir("owned_patch");
        write_blob(&dir, SETTINGS, r#"{"overlayLiveWords":false,"overlayProcessingStyle":"pulse","autoPaste":false,"disabled":false}"#).unwrap();
        std::thread::scope(|scope| {
            scope
                .spawn(|| patch_owned_setting(&dir, OverlaySettingField::AutoPaste, true).unwrap());
            scope.spawn(|| patch_owned_setting(&dir, OverlaySettingField::Disabled, true).unwrap());
        });
        let value: serde_json::Value =
            serde_json::from_str(&read_blob(&dir, SETTINGS).unwrap().unwrap()).unwrap();
        assert_eq!(
            value,
            serde_json::json!({"overlayLiveWords":false,"overlayProcessingStyle":"pulse","autoPaste":true,"disabled":true})
        );
        assert!(require_overlay_owner("overlay").is_ok());
        for owner in ["main", "dictation-preview", "diagnostics", ""] {
            assert!(require_overlay_owner(owner).is_err());
        }
        for field in ["overlayLiveWords", "overlayProcessingStyle", "__proto__"] {
            assert!(
                serde_json::from_value::<OverlaySettingField>(serde_json::json!(field)).is_err()
            );
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn invalid_blob_error_reports_location_not_content() {
        let error = validate_blob(HISTORY, "[\"synthetic-private-blob\",").unwrap_err();
        assert!(error.contains("line 1, column"));
        assert!(!error.contains("synthetic-private-blob"));
    }

    #[test]
    fn round_trips_each_blob_with_its_required_shape() {
        let dir = temp_dir("round_trip");
        for (spec, blob) in [
            (SETTINGS, r#"{"model":"tiny.en","settingsVersion":1}"#),
            (HISTORY, r#"[{"id":"one","text":"private transcript"}]"#),
            (STATS, r#"{"totalWords":42,"totalRecordings":2}"#),
            (THEME_LIBRARY, r#"{"version":1,"revision":1,"themes":[]}"#),
        ] {
            write_blob(&dir, spec, blob).unwrap();
            assert_eq!(read_blob(&dir, spec).unwrap().as_deref(), Some(blob));
        }
        assert_eq!(
            entries(&dir),
            vec![
                "history.json",
                "settings.json",
                "stats.json",
                "theme-library.json"
            ]
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn history_commit_recovers_between_publishes_and_discards_uncommitted_staging() {
        let dir = temp_dir("history_commit");
        let history = r#"[{"id":"fixture"}]"#;
        let trash = r#"[{"entry":{"id":"fixture"}}]"#;
        commit_history_blobs(&dir, history, "[]").unwrap();
        write_blob(&dir, HISTORY_STAGED, "[]").unwrap();
        write_blob(&dir, HISTORY_TRASH_STAGED, trash).unwrap();
        finish_history_commit(&dir).unwrap();
        assert_eq!(read_blob(&dir, HISTORY).unwrap().as_deref(), Some(history));
        assert_eq!(
            read_blob(&dir, HISTORY_TRASH).unwrap().as_deref(),
            Some("[]")
        );

        write_blob(&dir, HISTORY_STAGED, "[]").unwrap();
        write_blob(&dir, HISTORY_TRASH_STAGED, trash).unwrap();
        write_blob(&dir, HISTORY_COMMIT, "{}").unwrap();
        std::fs::rename(
            blob_path(&dir, HISTORY_TRASH_STAGED),
            blob_path(&dir, HISTORY_TRASH),
        )
        .unwrap();
        finish_history_commit(&dir).unwrap();
        assert_eq!(read_blob(&dir, HISTORY).unwrap().as_deref(), Some("[]"));
        assert_eq!(
            read_blob(&dir, HISTORY_TRASH).unwrap().as_deref(),
            Some(trash)
        );
        assert_eq!(entries(&dir), ["history-trash.json", "history.json"]);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn reports_none_for_missing_files() {
        let dir = temp_dir("missing");
        assert_eq!(read_blob(&dir, SETTINGS).unwrap(), None);
        assert_eq!(read_blob(&dir, HISTORY).unwrap(), None);
        assert_eq!(read_blob(&dir, STATS).unwrap(), None);
        assert_eq!(read_blob(&dir, THEME_LIBRARY).unwrap(), None);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn creates_the_data_directory_on_first_write() {
        let dir = temp_dir("create_dir").join("nested");
        write_blob(&dir, HISTORY, "[]").unwrap();
        assert_eq!(read_blob(&dir, HISTORY).unwrap().as_deref(), Some("[]"));
        std::fs::remove_dir_all(dir.parent().unwrap()).unwrap();
    }

    #[test]
    fn overwrites_atomically_and_leaves_no_temp_file() {
        let dir = temp_dir("overwrite");
        write_blob(&dir, STATS, r#"{"totalWords":1,"padding":"old"}"#).unwrap();
        write_blob(&dir, STATS, r#"{"totalWords":2}"#).unwrap();
        assert_eq!(
            read_blob(&dir, STATS).unwrap().as_deref(),
            Some(r#"{"totalWords":2}"#)
        );
        assert_eq!(entries(&dir), vec![STATS.file_name.to_string()]);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn durable_files_are_owner_read_write_only() {
        use std::os::unix::fs::PermissionsExt;

        let dir = temp_dir("permissions");
        write_blob(&dir, HISTORY, r#"[{"id":"private"}]"#).unwrap();
        let mode = std::fs::metadata(blob_path(&dir, HISTORY))
            .unwrap()
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(mode, 0o600);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn quarantines_invalid_json_without_logging_content() {
        let dir = temp_dir("not_json");
        std::fs::write(blob_path(&dir, HISTORY), "private transcript{{{").unwrap();
        assert_eq!(read_blob(&dir, HISTORY).unwrap(), None);
        let names = entries(&dir);
        assert_eq!(names.len(), 1, "unexpected entries: {names:?}");
        assert!(names[0].starts_with("history.json.corrupt-"), "{names:?}");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn quarantines_invalid_utf8() {
        let dir = temp_dir("invalid_utf8");
        std::fs::write(blob_path(&dir, STATS), [0xff, 0xfe]).unwrap();
        assert_eq!(read_blob(&dir, STATS).unwrap(), None);
        let names = entries(&dir);
        assert_eq!(names.len(), 1, "unexpected entries: {names:?}");
        assert!(names[0].starts_with("stats.json.corrupt-"), "{names:?}");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn enforces_each_container_shape() {
        let dir = temp_dir("shape");
        assert!(write_blob(&dir, SETTINGS, "[]").is_err());
        assert!(write_blob(&dir, HISTORY, "{}").is_err());
        assert!(write_blob(&dir, STATS, "[]").is_err());
        assert!(entries(&dir).is_empty());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn quarantines_an_oversized_file() {
        let dir = temp_dir("oversized");
        let padding = "a".repeat(STATS.max_bytes);
        std::fs::write(blob_path(&dir, STATS), format!(r#"{{"pad":"{padding}"}}"#)).unwrap();
        assert_eq!(read_blob(&dir, STATS).unwrap(), None);
        let names = entries(&dir);
        assert_eq!(names.len(), 1, "unexpected entries: {names:?}");
        assert!(names[0].starts_with("stats.json.corrupt-"), "{names:?}");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn rejects_an_oversized_save_without_touching_disk() {
        let dir = temp_dir("reject_oversized");
        let padding = "a".repeat(SETTINGS.max_bytes);
        let error = write_blob(&dir, SETTINGS, &format!(r#"{{"pad":"{padding}"}}"#)).unwrap_err();
        assert!(error.contains("too large"), "{error}");
        assert!(entries(&dir).is_empty());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn rejected_save_leaves_the_previous_blob_intact() {
        let dir = temp_dir("reject_keeps_previous");
        write_blob(&dir, HISTORY, r#"[{"id":"kept"}]"#).unwrap();
        assert!(write_blob(&dir, HISTORY, "{}").is_err());
        assert_eq!(
            read_blob(&dir, HISTORY).unwrap().as_deref(),
            Some(r#"[{"id":"kept"}]"#)
        );
        assert_eq!(entries(&dir), vec![HISTORY.file_name.to_string()]);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn clear_is_idempotent_and_affects_only_the_selected_blob() {
        let dir = temp_dir("clear");
        write_blob(&dir, HISTORY, "[]").unwrap();
        write_blob(&dir, STATS, "{}").unwrap();
        delete_blob(&dir, HISTORY).unwrap();
        delete_blob(&dir, HISTORY).unwrap();
        assert_eq!(read_blob(&dir, HISTORY).unwrap(), None);
        assert_eq!(read_blob(&dir, STATS).unwrap().as_deref(), Some("{}"));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn failed_write_leaves_no_temp_file_behind() {
        let dir = temp_dir("write_failure");
        std::fs::create_dir_all(temp_path_for(&blob_path(&dir, SETTINGS))).unwrap();
        assert!(write_blob(&dir, SETTINGS, "{}").is_err());
        assert!(!blob_path(&dir, SETTINGS).exists());
        assert_eq!(entries(&dir).len(), 1, "unexpected leftovers");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_read_of_a_corrupt_file_never_quarantines_a_fresh_file_published_meanwhile() {
        let dir = temp_dir("corrupt_then_published");
        std::fs::write(blob_path(&dir, SETTINGS), "{ not json").unwrap();
        let publish_dir = dir.clone();
        // The reader has rejected the corrupt file and is about to quarantine
        // it; a writer publishes a fresh settings file in exactly that window.
        *BEFORE_QUARANTINE.lock_or_recover() = Some(Box::new(move || {
            let dir = publish_dir.clone();
            std::thread::spawn(move || {
                write_blob(&dir, SETTINGS, r#"{"generation":42}"#).unwrap();
            })
            .join()
            .unwrap();
        }));
        let result = read_blob_serialized(&dir, SETTINGS);
        *BEFORE_QUARANTINE.lock_or_recover() = None;
        assert_eq!(
            result.unwrap().as_deref(),
            Some(r#"{"generation":42}"#),
            "the fresh publish must be what the reader returns"
        );
        assert_eq!(
            read_blob(&dir, SETTINGS).unwrap().as_deref(),
            Some(r#"{"generation":42}"#),
            "the published generation must survive"
        );
        assert!(
            entries(&dir).iter().all(|name| !name.contains(".corrupt-")),
            "the fresh file was quarantined: {:?}",
            entries(&dir)
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_corrupt_file_that_is_still_corrupt_is_quarantined_once() {
        let dir = temp_dir("corrupt_still_corrupt");
        std::fs::write(blob_path(&dir, SETTINGS), "{ not json").unwrap();
        assert_eq!(read_blob_serialized(&dir, SETTINGS).unwrap(), None);
        assert!(!blob_path(&dir, SETTINGS).exists());
        assert_eq!(
            entries(&dir)
                .iter()
                .filter(|name| name.contains(".corrupt-"))
                .count(),
            1
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_save_does_not_wait_for_an_unlocked_read() {
        let dir = temp_dir("save_not_blocked");
        write_blob(&dir, SETTINGS, r#"{"generation":1}"#).unwrap();
        let guard = WRITE_LOCK.lock_or_recover();
        // A valid read takes no lock, so it completes while a writer holds it.
        let (sender, receiver) = std::sync::mpsc::channel();
        let reader_dir = dir.clone();
        std::thread::spawn(move || {
            let _ = sender.send(read_blob_serialized(&reader_dir, SETTINGS));
        });
        let blob = receiver
            .recv_timeout(std::time::Duration::from_secs(5))
            .expect("a valid read must not wait for the writer lock");
        assert_eq!(blob.unwrap().as_deref(), Some(r#"{"generation":1}"#));
        drop(guard);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn temp_path_stays_in_the_data_directory() {
        let path = blob_path(Path::new("/tmp/murmur"), HISTORY);
        let temp = temp_path_for(&path);
        assert_eq!(temp.parent(), path.parent());
        assert_ne!(temp.file_name(), path.file_name());
    }

    #[test]
    fn theme_library_access_is_strictly_scoped_to_main() {
        assert!(require_main_window(MAIN_WINDOW_LABEL).is_ok());
        for label in [
            "diagnostics",
            "overlay",
            "transform-review",
            "unrecognized-window",
            "",
        ] {
            assert!(
                require_main_window(label).is_err(),
                "unexpected access for {label:?}"
            );
        }
    }
}
