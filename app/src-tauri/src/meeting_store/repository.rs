use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use rusqlite::{params, Connection, OpenFlags, OptionalExtension, TransactionBehavior, MAIN_DB};

use super::migrations;
use super::types::*;
use crate::meeting_review::{
    self, MeetingSpeakerLabels, MeetingWorkspace, ReviewEditBase, SaveMeetingReviewRequest,
    SavedMeetingReview,
};

const DATABASE_NAME: &str = "meetings.sqlite3";
const MAX_BACKUPS: usize = 3;
const DAY_MS: u64 = 86_400_000;
const TRASH_LIFETIME_MS: u64 = 30 * DAY_MS;
/// With `reuse_checked` on, how long the shared connection serves calls before
/// a background thread repeats the full integrity check.
const RECHECK_AFTER: Duration = Duration::from_secs(10 * 60);

fn storage_error() -> String {
    "The local meeting transcript store is unavailable.".to_string()
}

fn db_error(_: rusqlite::Error) -> String {
    storage_error()
}

/// Whether a repository call failed in SQLite, which always reports
/// [`storage_error`], rather than with an ordinary answer such as "no longer
/// exists", which says nothing about the database's health.
fn is_storage_failure<T>(result: &Result<T, String>) -> bool {
    result
        .as_ref()
        .is_err_and(|error| *error == storage_error())
}

fn now_ms() -> u64 {
    crate::sqlite_support::now_ms().try_into().unwrap_or(0)
}

fn trash_cutoff(now: u64) -> Result<i64, String> {
    Ok(to_i64(now)? - TRASH_LIFETIME_MS as i64)
}

fn to_i64(value: u64) -> Result<i64, String> {
    i64::try_from(value).map_err(|_| "The meeting timestamp is out of range.".to_string())
}

fn to_u64(value: i64) -> rusqlite::Result<u64> {
    u64::try_from(value).map_err(|error| {
        rusqlite::Error::FromSqlConversionFailure(
            0,
            rusqlite::types::Type::Integer,
            Box::new(error),
        )
    })
}

fn to_u32(value: i64) -> rusqlite::Result<u32> {
    u32::try_from(value).map_err(|error| {
        rusqlite::Error::FromSqlConversionFailure(
            0,
            rusqlite::types::Type::Integer,
            Box::new(error),
        )
    })
}

fn valid_session_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

fn owned_audio_path(root: &Path, relative: &str) -> Option<PathBuf> {
    if relative.is_empty() || relative.len() > 512 {
        return None;
    }
    let path = Path::new(relative);
    let mut components = path.components();
    if !matches!(components.next(), Some(Component::Normal(part)) if part == "audio")
        || components.clone().count() < 2
        || components.any(|component| !matches!(component, Component::Normal(_)))
    {
        return None;
    }
    Some(root.join(path))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum InitializationOutcome {
    Opened,
    Recovered,
    Reinitialized,
}

#[cfg(test)]
thread_local! {
    static CHECKED_OPENS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

/// Checked-connection opens (each runs `quick_check` and schema validation) on
/// this thread, so tests can prove an operation validates the database once.
#[cfg(test)]
pub(crate) fn checked_opens() -> usize {
    CHECKED_OPENS.with(std::cell::Cell::get)
}

#[derive(Debug)]
struct CachedConnection {
    connection: Connection,
    /// When the full check is next due. `None` after a SQLite error or a failed
    /// background recheck: [`MeetingRepository::with_checked`] then checks first.
    recheck_at: Option<Instant>,
}

impl CachedConnection {
    fn just_checked(connection: Connection) -> Self {
        Self {
            connection,
            recheck_at: Some(Instant::now() + RECHECK_AFTER),
        }
    }
}

#[derive(Clone, Debug)]
pub struct MeetingRepository {
    root: PathBuf,
    db_path: PathBuf,
    /// Persistent validated SQLite connection shared across repository calls.
    /// Avoids per-call connection open + 5 PRAGMAs + full-DB `quick_check` +
    /// 25-PRAGMA schema/FK validation on every read and write.
    conn: Arc<Mutex<Option<CachedConnection>>>,
    /// Opt-in: [`Self::with_checked`] reuses `conn` instead of checking the
    /// whole database on every call.
    pub(super) reuse_checked: Arc<AtomicBool>,
    /// Experimental `skipUnchangedMeetingBackup` setting, read once at launch.
    skip_unchanged_backup: bool,
}

struct InitializationLease {
    root: PathBuf,
    _file: fs::File,
}

impl InitializationLease {
    fn acquire(root: &Path) -> Result<Self, String> {
        let mut options = fs::OpenOptions::new();
        options.read(true).write(true).create(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600).custom_flags(libc::O_NOFOLLOW);
        }
        let file = options
            .open(root.join(".meeting-initialize.lock"))
            .map_err(|_| storage_error())?;
        file.try_lock().map_err(|error| match error {
            fs::TryLockError::WouldBlock => {
                "Another Murmur instance is initializing meeting data. Try again shortly."
                    .to_string()
            }
            fs::TryLockError::Error(_) => storage_error(),
        })?;
        Ok(Self {
            root: root.to_path_buf(),
            _file: file,
        })
    }
}

struct RecoveryCandidate {
    path: PathBuf,
}

impl RecoveryCandidate {
    fn sweep_abandoned(lease: &InitializationLease) -> Result<(), String> {
        let root = &lease.root;
        for entry in fs::read_dir(root).map_err(|_| storage_error())? {
            let entry = entry.map_err(|_| storage_error())?;
            let name = entry.file_name();
            let Some((id, suffix)) = name
                .to_str()
                .and_then(|name| name.strip_prefix(".meeting-recovery-"))
                .and_then(|name| name.split_once(".sqlite3"))
            else {
                continue;
            };
            if uuid::Uuid::parse_str(id).is_ok() && matches!(suffix, "" | "-wal" | "-shm") {
                fs::remove_file(entry.path()).map_err(|_| storage_error())?;
            }
        }
        Ok(())
    }

    fn from_backup(lease: &InitializationLease, backup: &Path) -> Result<Option<Self>, String> {
        let root = &lease.root;
        let source = Connection::open_with_flags(backup, OpenFlags::SQLITE_OPEN_READ_ONLY)
            .map_err(db_error)?;
        match migrations::quick_check(&source)
            .and_then(|()| migrations::validate_supported_schema(&source))
        {
            Ok(()) => {}
            Err(error) if error.is_invalid_backup() => return Ok(None),
            Err(error) => return Err(error.message()),
        }
        let path = root.join(format!(
            ".meeting-recovery-{}.sqlite3",
            uuid::Uuid::new_v4()
        ));
        let mut options = fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        options.open(&path).map_err(|_| storage_error())?;
        let candidate = Self { path };
        source
            .backup(MAIN_DB, &candidate.path, None)
            .map_err(db_error)?;
        let connection = Connection::open(&candidate.path).map_err(db_error)?;
        configure_connection(&connection).map_err(db_error)?;
        match migrations::migrate(&connection) {
            Ok(()) => {}
            Err(error) if error.is_invalid_backup() => return Ok(None),
            Err(error) => return Err(error.message()),
        }
        migrations::quick_check(&connection).map_err(migrations::MeetingDatabaseError::message)?;
        connection
            .pragma_update(None, "journal_mode", "DELETE")
            .map_err(db_error)?;
        drop(connection);
        fs::File::open(&candidate.path)
            .and_then(|file| file.sync_all())
            .map_err(|_| storage_error())?;
        Ok(Some(candidate))
    }

    fn publish(self, path: &Path, _lease: &InitializationLease) -> Result<(), String> {
        fs::rename(&self.path, path).map_err(|_| storage_error())?;
        if let Some(parent) = path.parent() {
            fs::File::open(parent)
                .and_then(|directory| directory.sync_all())
                .map_err(|_| storage_error())?;
        }
        Ok(())
    }
}

impl Drop for RecoveryCandidate {
    fn drop(&mut self) {
        remove_sidecars(&self.path);
        let _ = fs::remove_file(&self.path);
    }
}

fn initialize_root(root: &Path) -> Result<PathBuf, String> {
    let name = match root.components().next_back() {
        Some(Component::Normal(name)) => name,
        _ => return Err(storage_error()),
    };
    let parent = root
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(parent).map_err(|_| storage_error())?;
    let root = parent
        .canonicalize()
        .map_err(|_| storage_error())?
        .join(name);
    match fs::create_dir(&root) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
        Err(_) => return Err(storage_error()),
    }
    crate::platform::open_no_symlinks(&root, libc::O_DIRECTORY | libc::O_CLOEXEC)
        .map_err(|_| storage_error())?;
    Ok(root)
}

impl MeetingRepository {
    pub fn initialize(root: PathBuf) -> Result<(Self, InitializationOutcome), String> {
        Self::initialize_with(root, false)
    }

    pub fn initialize_with(
        root: PathBuf,
        skip_unchanged_backup: bool,
    ) -> Result<(Self, InitializationOutcome), String> {
        // The app-data location may have a system or user-managed symlinked
        // ancestor (for example macOS `/tmp`). Resolve only that parent, then
        // prove the meeting-store directory itself has no symlink before any
        // lease or database operation can use it.
        let root = initialize_root(&root)?;
        let lease = InitializationLease::acquire(&root)?;
        fs::create_dir_all(root.join("audio")).map_err(|_| storage_error())?;
        fs::create_dir_all(root.join("backups")).map_err(|_| storage_error())?;
        fs::create_dir_all(root.join("quarantine")).map_err(|_| storage_error())?;
        RecoveryCandidate::sweep_abandoned(&lease)?;
        let repository = Self {
            db_path: root.join(DATABASE_NAME),
            root,
            conn: Arc::default(),
            reuse_checked: Arc::default(),
            skip_unchanged_backup,
        };
        let mut outcome = InitializationOutcome::Opened;
        let mut reusable_connection: Option<Connection> = None;
        if repository.db_path.exists() {
            let connection = repository.open_raw()?;
            let validity = configure_connection(&connection)
                .map_err(migrations::MeetingDatabaseError::from)
                .and_then(|()| migrations::quick_check(&connection));
            match validity {
                Ok(()) => {
                    reusable_connection = Some(connection);
                }
                Err(error) if error.is_corrupt() => {
                    drop(connection);
                    outcome = repository.recover_corrupt_database(&lease)?
                }
                Err(error) => {
                    drop(connection);
                    return Err(error.message());
                }
            }
        } else if !backup_files_newest_first(&repository.root.join("backups"))?.is_empty() {
            outcome = repository.recover_corrupt_database(&lease)?;
        }
        let already_checked = reusable_connection.is_some();
        let connection = match reusable_connection {
            Some(connection) => connection,
            None => {
                let connection = repository.open_raw()?;
                configure_connection(&connection).map_err(db_error)?;
                connection
            }
        };
        let old_version = migrations::schema_version(&connection)
            .map_err(migrations::MeetingDatabaseError::message)?;
        if old_version > 0 && old_version < MEETING_STORE_SCHEMA_VERSION {
            repository.create_backup(&connection, old_version)?;
        }
        migrations::migrate(&connection).map_err(migrations::MeetingDatabaseError::message)?;
        if !already_checked || old_version != MEETING_STORE_SCHEMA_VERSION {
            migrations::quick_check(&connection)
                .map_err(migrations::MeetingDatabaseError::message)?;
        }
        let has_active_session = connection
            .query_row(
                "SELECT 1 FROM meeting_sessions WHERE status='active' LIMIT 1",
                [],
                |_| Ok(()),
            )
            .optional()
            .map_err(db_error)?
            .is_some();
        if has_active_session {
            connection
                .execute(
                    "UPDATE meeting_sessions SET status='interrupted', ended_at_ms=COALESCE(ended_at_ms, ?) WHERE status='active'",
                    [to_i64(now_ms())?],
                )
                .map_err(db_error)?;
        }
        // The app exits without closing SQLite, so any session that wrote leaves
        // a WAL and the fingerprint below cannot vouch for the file. Only after
        // the integrity check above. If this fails, the WAL stays and the
        // fingerprint refuses, so the backup is made as usual.
        if skip_unchanged_backup {
            truncate_wal(&connection);
        }
        let needs_startup_backup = outcome != InitializationOutcome::Opened
            || old_version != MEETING_STORE_SCHEMA_VERSION
            || has_active_session
            || !repository.startup_backup_is_current()?;
        if needs_startup_backup {
            repository.create_backup(&connection, MEETING_STORE_SCHEMA_VERSION)?;
        }
        // Store the already-validated connection for immediate reuse without
        // repeating `quick_check` and schema validation on the first call.
        *repository.lock_connection() = Some(CachedConnection::just_checked(connection));
        repository.sweep_orphan_audio()?;
        Ok((repository, outcome))
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    /// Ask SQLite to release cached page-cache memory and passively checkpoint
    /// the WAL when the app goes idle.
    pub fn shrink_memory(&self) {
        let guard = self.lock_connection();
        if let Some(cached) = guard.as_ref() {
            let _ = cached
                .connection
                .execute_batch("PRAGMA wal_checkpoint(PASSIVE); PRAGMA shrink_memory;");
        }
    }

    /// Fold the WAL into the database at quit. Never waits: a store still in
    /// use keeps its WAL, and the next launch deals with it.
    pub fn checkpoint_on_exit(&self) {
        if !self.skip_unchanged_backup {
            return;
        }
        if let Ok(guard) = self.conn.try_lock() {
            if let Some(cached) = guard.as_ref() {
                truncate_wal(&cached.connection);
            }
        }
    }

    pub fn audio_path(&self, relative: &str) -> Result<PathBuf, String> {
        owned_audio_path(&self.root, relative)
            .ok_or_else(|| "The meeting audio spool reference is invalid.".to_string())
    }

    pub fn status(&self) -> Result<MeetingStoreStatus, String> {
        self.with_connection(|connection| {
            let session_count = connection
                .query_row(
                    "SELECT COUNT(*) FROM meeting_sessions WHERE deleted_at_ms IS NULL",
                    [],
                    |row| row.get::<_, i64>(0),
                )
                .map_err(db_error)?;
            let pending = connection
                .query_row(
                    "SELECT COUNT(*) FROM meeting_segments g JOIN meeting_sessions s ON s.id=g.session_id WHERE g.status='pending' AND s.deleted_at_ms IS NULL",
                    [],
                    |row| row.get::<_, i64>(0),
                )
                .map_err(db_error)?;
            Ok(MeetingStoreStatus {
                availability: MeetingStoreAvailability::Available,
                schema_version: MEETING_STORE_SCHEMA_VERSION,
                session_count: to_u64(session_count).map_err(db_error)?,
                pending_segment_count: to_u64(pending).map_err(db_error)?,
            })
        })
    }

    pub fn create_session(
        &self,
        id: &str,
        model_name: &str,
        language: &str,
        smart_punctuation: bool,
        retain_audio: bool,
    ) -> Result<MeetingSession, String> {
        if !valid_session_id(id) || model_name.len() > 128 || language.len() > 32 {
            return Err("The meeting session metadata is invalid.".to_string());
        }
        let started_at_ms = to_i64(now_ms())?;
        self.with_connection(|connection| {
            connection
                .execute(
                    "INSERT INTO meeting_sessions(id, started_at_ms, status, model_name, language, smart_punctuation, retain_audio) VALUES (?, ?, 'active', ?, ?, ?, ?)",
                    params![
                        id,
                        started_at_ms,
                        model_name,
                        language,
                        smart_punctuation,
                        retain_audio
                    ],
                )
                .map_err(db_error)?;
            session_by_id(connection, id)?
                .ok_or_else(|| "The meeting transcript no longer exists.".to_string())
        })
    }

    pub fn finish_session(
        &self,
        id: &str,
        status: MeetingSessionStatus,
        error_code: Option<&str>,
    ) -> Result<(), String> {
        if status == MeetingSessionStatus::Active {
            return Err("An active meeting cannot be finalized as active.".to_string());
        }
        let ended_at = to_i64(now_ms())?;
        self.with_connection(|connection| {
            connection
                .execute(
                    "UPDATE meeting_sessions SET status=?, ended_at_ms=?, error_code=? WHERE id=?",
                    params![status.as_db(), ended_at, error_code, id],
                )
                .map_err(db_error)?;
            Ok(())
        })
    }

    /// Only call after the capture worker has flushed and stopped writing.
    /// Count all segments, including pending and failed, under the write lock.
    pub(crate) fn discard_empty_active_session(&self, id: &str) -> Result<bool, String> {
        crate::meeting_audio::validate_session_id(id)?;
        self.with_connection(|connection| {
            let transaction = connection
                .transaction_with_behavior(TransactionBehavior::Immediate)
                .map_err(db_error)?;
            let removed = transaction
                .execute(
                    "DELETE FROM meeting_sessions WHERE id=?1 AND status='active'
                     AND NOT EXISTS (SELECT 1 FROM meeting_segments WHERE session_id=?1)",
                    [id],
                )
                .map_err(db_error)?;
            if removed == 0 {
                return Ok(false);
            }
            transaction
                .execute("DELETE FROM meeting_sessions_fts WHERE session_id=?", [id])
                .map_err(db_error)?;
            transaction
                .execute("DELETE FROM meeting_review_fts WHERE session_id=?", [id])
                .map_err(db_error)?;
            // A successful flush writes a segment row for every spooled WAV. With
            // no rows there can only be an empty spool directory; the separately
            // owned diarization scratch audio is dropped by the supervisor.
            crate::meeting_audio::remove_empty_session_audio(&self.root, id)?;
            transaction.commit().map_err(db_error)?;
            Ok(true)
        })
    }

    #[allow(clippy::too_many_arguments)]
    pub fn insert_pending_segment(
        &self,
        session_id: &str,
        speaker: MeetingSpeaker,
        sequence: u64,
        start_ms: u64,
        end_ms: u64,
        audio_relative_path: &str,
    ) -> Result<i64, String> {
        if !valid_session_id(session_id)
            || owned_audio_path(&self.root, audio_relative_path).is_none()
        {
            return Err("The meeting audio spool reference is invalid.".to_string());
        }
        let seq = to_i64(sequence)?;
        let start = to_i64(start_ms)?;
        let end = to_i64(end_ms)?;
        self.with_connection(|connection| {
            connection
                .execute(
                    "INSERT INTO meeting_segments(session_id, speaker, sequence, start_ms, end_ms, status, audio_relative_path) VALUES (?, ?, ?, ?, ?, 'pending', ?)",
                    params![
                        session_id,
                        speaker.as_db(),
                        seq,
                        start,
                        end,
                        audio_relative_path,
                    ],
                )
                .map_err(db_error)?;
            Ok(connection.last_insert_rowid())
        })
    }

    pub fn finalize_segment(&self, id: i64, text: &str, keep_audio: bool) -> Result<(), String> {
        if text.len() > 256 * 1024 {
            return Err("The meeting transcript segment is too large.".to_string());
        }
        self.with_connection(|connection| {
            let transaction = connection.transaction().map_err(db_error)?;
            let session_id: String = transaction
                .query_row(
                    "SELECT session_id FROM meeting_segments WHERE id=? AND status='pending'",
                    [id],
                    |row| row.get(0),
                )
                .map_err(db_error)?;
            transaction
                .execute(
                    "UPDATE meeting_segments SET status='final', text=?, audio_relative_path=CASE WHEN ? THEN audio_relative_path ELSE NULL END, error_code=NULL WHERE id=? AND status='pending'",
                    params![text, keep_audio, id],
                )
                .map_err(db_error)?;
            transaction
                .execute("DELETE FROM meeting_segments_fts WHERE segment_id=?", [id])
                .map_err(db_error)?;
            if !text.trim().is_empty() {
                transaction
                    .execute(
                        "INSERT INTO meeting_segments_fts(segment_id, session_id, text) VALUES (?, ?, ?)",
                        params![id, session_id, text],
                    )
                    .map_err(db_error)?;
            }
            transaction.commit().map_err(db_error)
        })
    }

    pub fn fail_segment(&self, id: i64, error_code: &str) -> Result<(), String> {
        self.with_connection(|connection| {
            connection
                .execute(
                    "UPDATE meeting_segments SET status='failed', error_code=? WHERE id=? AND status='pending'",
                    params![error_code, id],
                )
                .map_err(db_error)?;
            Ok(())
        })
    }

    /// Returns only the oldest pending item so crash recovery and live
    /// inference never materialize an unbounded meeting backlog in memory.
    pub fn next_pending_segment(&self) -> Result<Option<PendingMeetingSegment>, String> {
        self.with_connection(|connection| {
            connection
                .query_row(
                    "SELECT g.id, g.session_id, g.speaker, g.sequence, g.start_ms, g.end_ms, g.audio_relative_path, s.model_name, s.language, s.smart_punctuation, s.retain_audio
                     FROM meeting_segments g JOIN meeting_sessions s ON s.id=g.session_id
                     WHERE g.status='pending' AND s.deleted_at_ms IS NULL AND g.audio_relative_path IS NOT NULL ORDER BY g.id ASC LIMIT 1",
                    [],
                    |row| {
                        Ok(PendingMeetingSegment {
                            id: row.get(0)?,
                            session_id: row.get(1)?,
                            speaker: MeetingSpeaker::from_db(&row.get::<_, String>(2)?)?,
                            sequence: to_u64(row.get(3)?)?,
                            start_ms: to_u64(row.get(4)?)?,
                            end_ms: to_u64(row.get(5)?)?,
                            audio_relative_path: row.get(6)?,
                            model_name: row.get(7)?,
                            language: row.get(8)?,
                            smart_punctuation: row.get(9)?,
                            retain_audio: row.get(10)?,
                        })
                    },
                )
                .optional()
                .map_err(db_error)
        })
    }

    pub fn list_sessions(
        &self,
        query: Option<&str>,
        offset: u64,
        limit: u32,
    ) -> Result<MeetingPage, String> {
        let limit = limit.clamp(1, MAX_MEETING_PAGE_SIZE);
        let offset_i64 = to_i64(offset)?;
        let query = query.map(str::trim).filter(|query| !query.is_empty());
        let fts = query.map(fts_query).transpose()?;
        self.with_connection(|connection| {
            let transaction = connection.transaction().map_err(db_error)?;
            let mut search_matches = std::collections::BTreeMap::new();
            let (total, sessions) = if let Some(fts_query) = fts.as_deref() {
                let cte = super::search::MATCHES_CTE;
                // Evaluate the 3-table FTS5 CTE exactly ONCE for the entire search.
                let matches_sql = format!(
                    "{cte} SELECT m.session_id, m.field, s.started_at_ms
                     FROM matches m
                     JOIN meeting_sessions s ON s.id = m.session_id
                     WHERE s.deleted_at_ms IS NULL
                     ORDER BY s.started_at_ms DESC, m.session_id DESC, m.field ASC"
                );
                let mut all_fields: std::collections::HashMap<String, Vec<MeetingSearchField>> =
                    std::collections::HashMap::new();
                let mut ordered_ids: Vec<String> = Vec::new();
                {
                    let mut stmt = transaction.prepare(&matches_sql).map_err(db_error)?;
                    let rows = stmt
                        .query_map([fts_query], |row| {
                            Ok((
                                row.get::<_, String>(0)?,
                                MeetingSearchField::from_db(&row.get::<_, String>(1)?)?,
                            ))
                        })
                        .map_err(db_error)?;
                    for item in rows {
                        let (id, field) = item.map_err(db_error)?;
                        let entry = all_fields.entry(id.clone()).or_insert_with(|| {
                            ordered_ids.push(id);
                            Vec::new()
                        });
                        if entry.last() != Some(&field) {
                            entry.push(field);
                        }
                    }
                }
                let total = ordered_ids.len() as u64;
                let page_start = (offset as usize).min(ordered_ids.len());
                let page_end = page_start.saturating_add(limit as usize).min(ordered_ids.len());
                let page_ids = &ordered_ids[page_start..page_end];
                let sessions = if page_ids.is_empty() {
                    Vec::new()
                } else {
                    for id in page_ids {
                        if let Some(fields) = all_fields.remove(id) {
                            search_matches.insert(id.clone(), fields);
                        }
                    }
                    let placeholders = std::iter::repeat_n("?", page_ids.len())
                        .collect::<Vec<_>>()
                        .join(",");
                    let sql = format!(
                        "{} WHERE s.id IN ({placeholders}) ORDER BY s.started_at_ms DESC, s.id DESC",
                        session_query()
                    );
                    let mut statement = transaction.prepare(&sql).map_err(db_error)?;
                    let bound: Vec<&dyn rusqlite::ToSql> =
                        page_ids.iter().map(|id| id as &dyn rusqlite::ToSql).collect();
                    let rows = statement
                        .query_map(bound.as_slice(), row_to_session)
                        .map_err(db_error)?
                        .collect::<Result<Vec<_>, _>>()
                        .map_err(db_error)?;
                    rows
                };
                (total, sessions)
            } else {
                let total = transaction
                    .query_row(
                        "SELECT COUNT(*) FROM meeting_sessions WHERE deleted_at_ms IS NULL",
                        [],
                        |row| row.get::<_, i64>(0),
                    )
                    .map_err(db_error)?;
                let total_u64 = to_u64(total).map_err(db_error)?;
                let sessions = if total_u64 == 0 || offset >= total_u64 {
                    Vec::new()
                } else {
                    // Paginate session IDs first so correlated segment subqueries only
                    // execute for the rows returned on this page.
                    let sql = format!(
                        "WITH page AS (
                           SELECT id FROM meeting_sessions
                           WHERE deleted_at_ms IS NULL
                           ORDER BY started_at_ms DESC, id DESC
                           LIMIT ?1 OFFSET ?2
                         )
                         {} JOIN page ON page.id = s.id
                         ORDER BY s.started_at_ms DESC, s.id DESC",
                        session_query()
                    );
                    let mut statement = transaction.prepare(&sql).map_err(db_error)?;
                    let rows = statement
                        .query_map(params![i64::from(limit), offset_i64], row_to_session)
                        .map_err(db_error)?
                        .collect::<Result<Vec<_>, _>>()
                        .map_err(db_error)?;
                    rows
                };
                (total_u64, sessions)
            };
            transaction.commit().map_err(db_error)?;
            Ok(MeetingPage {
                sessions,
                search_matches,
                total,
                offset,
                limit,
            })
        })
    }

    pub fn get_session(&self, id: &str) -> Result<MeetingSession, String> {
        self.with_connection(|connection| {
            session_by_id(connection, id)?
                .ok_or_else(|| "The meeting transcript no longer exists.".to_string())
        })
    }

    pub(crate) fn audio_manifest(
        &self,
        session_id: &str,
        from_ms: u64,
        channel: crate::meeting_audio::PlaybackChannel,
        cursor: Option<&crate::meeting_audio::AudioCursor>,
        limit: u32,
    ) -> Result<crate::meeting_audio::AudioManifest, String> {
        crate::meeting_audio::validate_manifest_request(session_id, from_ms, cursor, limit)?;
        self.with_connection(|connection| {
            self.audio_manifest_on(connection, session_id, from_ms, channel, cursor, limit)
        })
    }

    /// [`Self::audio_manifest`] on a connection the caller already opened and
    /// checked, so a long operation validates the database once.
    pub(crate) fn audio_manifest_on(
        &self,
        connection: &Connection,
        session_id: &str,
        from_ms: u64,
        channel: crate::meeting_audio::PlaybackChannel,
        cursor: Option<&crate::meeting_audio::AudioCursor>,
        limit: u32,
    ) -> Result<crate::meeting_audio::AudioManifest, String> {
        use crate::meeting_audio::{
            AudioChunk, AudioCursor, AudioManifest, AudioUnavailableReason, AUDIO_UNAVAILABLE,
            MAX_CHUNK_DURATION_MS, MAX_SAFE_INTEGER,
        };
        crate::meeting_audio::validate_manifest_request(session_id, from_ms, cursor, limit)?;
        let session = connection
            .query_row(
                "SELECT retain_audio, status, ended_at_ms FROM meeting_sessions WHERE id=? AND deleted_at_ms IS NULL",
                [session_id],
                |row| {
                    Ok((
                        row.get::<_, bool>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, Option<i64>>(2)?,
                    ))
                },
            )
            .optional()
            .map_err(db_error)?
            .ok_or(AUDIO_UNAVAILABLE)?;
        if !session.0 {
            return Ok(AudioManifest::Unavailable {
                reason: AudioUnavailableReason::NotRetained,
            });
        }
        if session.1 == "active" || session.2.is_none() {
            return Ok(AudioManifest::Unavailable {
                reason: AudioUnavailableReason::NotFinished,
            });
        }
        let duration_ms = connection.query_row(
            "SELECT MAX(end_ms) FROM meeting_segments WHERE session_id=? AND status IN ('final','failed') AND audio_relative_path IS NOT NULL",
            [session_id], |row| row.get::<_, Option<i64>>(0),
        ).map_err(db_error)?;
        let Some(duration_ms) = duration_ms else {
            return Ok(AudioManifest::Unavailable {
                reason: AudioUnavailableReason::NoAudio,
            });
        };
        let duration_ms = to_u64(duration_ms).map_err(db_error)?;
        if duration_ms > MAX_SAFE_INTEGER {
            return Err(AUDIO_UNAVAILABLE.into());
        }
        let mut statement = connection.prepare(
            "SELECT id, speaker, start_ms, end_ms FROM meeting_segments
             WHERE session_id=?1 AND status IN ('final','failed') AND audio_relative_path IS NOT NULL
               AND end_ms>?2 AND (?3 IS NULL OR speaker=?3)
               AND (?4 IS NULL OR start_ms>?4 OR (start_ms=?4 AND id>?5))
             ORDER BY start_ms ASC, id ASC LIMIT ?6",
        ).map_err(db_error)?;
        let mut chunks = statement
            .query_map(
                params![
                    session_id,
                    to_i64(from_ms)?,
                    channel.database_filter(),
                    cursor.map(|cursor| cursor.start_ms as i64),
                    cursor.map(|cursor| cursor.segment_id),
                    limit + 1,
                ],
                |row| {
                    let channel = MeetingSpeaker::from_db(&row.get::<_, String>(1)?)?;
                    Ok(AudioChunk {
                        segment_id: row.get(0)?,
                        channel,
                        start_ms: to_u64(row.get(2)?)?,
                        end_ms: to_u64(row.get(3)?)?,
                    })
                },
            )
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;
        if chunks.iter().any(|chunk| {
            chunk.segment_id <= 0
                || chunk.segment_id as u64 > MAX_SAFE_INTEGER
                || chunk.end_ms > MAX_SAFE_INTEGER
                || chunk.start_ms >= chunk.end_ms
                || chunk.end_ms - chunk.start_ms > MAX_CHUNK_DURATION_MS
        }) {
            return Err(AUDIO_UNAVAILABLE.into());
        }
        let has_more = chunks.len() > limit as usize;
        chunks.truncate(limit as usize);
        let next_cursor = if has_more {
            chunks.last().map(|chunk| AudioCursor {
                start_ms: chunk.start_ms,
                segment_id: chunk.segment_id,
            })
        } else {
            None
        };
        Ok(AudioManifest::Available {
            session_id: session_id.to_string(),
            duration_ms,
            chunks,
            next_cursor,
        })
    }

    pub(crate) fn audio_reference(
        &self,
        session_id: &str,
        segment_id: i64,
    ) -> Result<crate::meeting_audio::OwnedAudioReference, String> {
        crate::meeting_audio::validate_session_id(session_id)?;
        self.with_connection(|connection| {
            self.audio_reference_on(connection, session_id, segment_id)
        })
    }

    /// A connection that has passed the integrity and schema checks once, for an
    /// operation that resolves many segments through [`Self::audio_reference_on`].
    pub(crate) fn open_audio_connection(&self) -> Result<Connection, String> {
        self.open_checked()
    }

    /// The per-segment ownership check behind [`Self::audio_reference`], on a
    /// connection the caller already opened and checked.
    pub(crate) fn audio_reference_on(
        &self,
        connection: &Connection,
        session_id: &str,
        segment_id: i64,
    ) -> Result<crate::meeting_audio::OwnedAudioReference, String> {
        use crate::meeting_audio::{
            OwnedAudioReference, AUDIO_UNAVAILABLE, MAX_CHUNK_DURATION_MS, MAX_SAFE_INTEGER,
        };
        crate::meeting_audio::validate_session_id(session_id)?;
        let row = connection.query_row(
            "SELECT g.audio_relative_path, g.speaker, g.sequence, g.start_ms, g.end_ms
             FROM meeting_segments g JOIN meeting_sessions s ON s.id=g.session_id
             WHERE s.id=?1 AND s.deleted_at_ms IS NULL AND g.id=?2 AND s.retain_audio=1 AND s.status!='active' AND s.ended_at_ms IS NOT NULL
               AND g.status IN ('final','failed') AND g.audio_relative_path IS NOT NULL",
            params![session_id, segment_id], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, i64>(2)?, row.get::<_, i64>(3)?, row.get::<_, i64>(4)?)),
        ).optional().map_err(db_error)?.ok_or(AUDIO_UNAVAILABLE)?;
        let channel = MeetingSpeaker::from_db(&row.1).map_err(db_error)?;
        let sequence = to_u64(row.2).map_err(db_error)?;
        let start_ms = to_u64(row.3).map_err(db_error)?;
        let end_ms = to_u64(row.4).map_err(db_error)?;
        let expected = format!("audio/{session_id}/{}-{sequence:08}.wav", channel.as_db());
        if row.0 != expected
            || end_ms > MAX_SAFE_INTEGER
            || start_ms >= end_ms
            || end_ms - start_ms > MAX_CHUNK_DURATION_MS
        {
            return Err(AUDIO_UNAVAILABLE.into());
        }
        Ok(OwnedAudioReference {
            path: self.root.join(expected),
            duration_ms: end_ms - start_ms,
        })
    }

    /// Whether the session still exists as a finished, audio-retaining meeting.
    /// Distinguishes a meeting deleted or pruned mid-operation from a segment
    /// file that was already gone.
    pub(crate) fn audio_session_intact_on(
        &self,
        connection: &Connection,
        session_id: &str,
    ) -> Result<bool, String> {
        crate::meeting_audio::validate_session_id(session_id)?;
        connection
            .query_row(
                "SELECT 1 FROM meeting_sessions
                 WHERE id=? AND deleted_at_ms IS NULL AND retain_audio=1 AND status!='active' AND ended_at_ms IS NOT NULL",
                [session_id],
                |_| Ok(()),
            )
            .optional()
            .map(|row| row.is_some())
            .map_err(db_error)
    }

    /// Whether the segment row still belongs to the session.
    pub(crate) fn audio_segment_present_on(
        &self,
        connection: &Connection,
        session_id: &str,
        segment_id: i64,
    ) -> Result<bool, String> {
        connection
            .query_row(
                "SELECT 1 FROM meeting_segments g JOIN meeting_sessions s ON s.id=g.session_id WHERE g.id=? AND g.session_id=? AND g.audio_relative_path IS NOT NULL AND s.deleted_at_ms IS NULL",
                params![segment_id, session_id],
                |_| Ok(()),
            )
            .optional()
            .map(|row| row.is_some())
            .map_err(db_error)
    }

    pub fn save_metadata(
        &self,
        request: SaveMeetingMetadataRequest,
    ) -> Result<MeetingWorkspace, String> {
        self.save_metadata_from(request, MeetingTitleSource::Manual)
    }

    pub(crate) fn save_calendar_metadata(
        &self,
        request: SaveMeetingMetadataRequest,
    ) -> Result<MeetingWorkspace, String> {
        self.save_metadata_from(request, MeetingTitleSource::Calendar)
    }

    fn save_metadata_from(
        &self,
        request: SaveMeetingMetadataRequest,
        source: MeetingTitleSource,
    ) -> Result<MeetingWorkspace, String> {
        let session_id = request.session_id.trim().to_string();
        if !valid_session_id(&session_id) {
            return Err("The meeting metadata request is invalid.".into());
        }
        let title = validate_optional_metadata_text(
            request.title,
            MAX_MEETING_TITLE_CHARS,
            "The meeting title is invalid.",
        )?;
        if request.attendees.len() > MAX_MEETING_ATTENDEES {
            return Err(format!(
                "A meeting can have at most {MAX_MEETING_ATTENDEES} attendees."
            ));
        }
        let attendees = request
            .attendees
            .into_iter()
            .map(|attendee| {
                validate_required_metadata_text(
                    attendee,
                    MAX_MEETING_ATTENDEE_CHARS,
                    "A meeting attendee is invalid.",
                )
            })
            .collect::<Result<Vec<_>, _>>()?;
        let attendees_json = serde_json::to_string(&attendees).map_err(|_| storage_error())?;
        let title_source = title.as_ref().map(|_| source);
        self.with_checked(|connection| {
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let changed = transaction
            .execute(
                "UPDATE meeting_sessions SET title=?, title_source=?, attendees_json=? WHERE id=? AND deleted_at_ms IS NULL",
                params![
                    title.as_deref(),
                    title_source.map(MeetingTitleSource::as_db),
                    attendees_json,
                    session_id
                ],
            )
            .map_err(db_error)?;
        if changed != 1 {
            return Err("The meeting transcript no longer exists.".into());
        }
        transaction
            .execute(
                "DELETE FROM meeting_sessions_fts WHERE session_id=?",
                [&session_id],
            )
            .map_err(db_error)?;
        if let Some(title) = title.as_deref() {
            transaction
                .execute(
                    "INSERT INTO meeting_sessions_fts(session_id, title) VALUES (?, ?)",
                    params![session_id, title],
                )
                .map_err(db_error)?;
        }
        transaction.commit().map_err(db_error)
        })?;
        self.workspace(&session_id)
    }

    pub fn detail(&self, id: &str) -> Result<MeetingDetail, String> {
        self.with_connection(|connection| self.detail_on(connection, id))
    }

    fn detail_on(&self, connection: &Connection, id: &str) -> Result<MeetingDetail, String> {
        let session = session_by_id(connection, id)?
            .ok_or_else(|| "The meeting transcript no longer exists.".to_string())?;
        let mut statement = connection
            .prepare(
                "SELECT id, session_id, speaker, remote_speaker_id, sequence, start_ms, end_ms, status, text, audio_relative_path IS NOT NULL, error_code
                 FROM meeting_segments WHERE session_id=? ORDER BY start_ms ASC, id ASC",
            )
            .map_err(db_error)?;
        let mut segments = statement
            .query_map([id], row_to_segment)
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;
        crate::meeting_echo::mark_speaker_echoes(&mut segments);
        Ok(MeetingDetail {
            session,
            segments,
            artifact: None,
        })
    }

    /// Segments near `[start_ms, end_ms]` with speaker echoes marked. The
    /// margin covers every segment an echo decision in that span depends on,
    /// so live updates agree with a full transcript read.
    pub(crate) fn echo_context(
        &self,
        session_id: &str,
        start_ms: u64,
        end_ms: u64,
    ) -> Result<Vec<MeetingSegment>, String> {
        let hi = to_i64(end_ms.saturating_add(crate::meeting_echo::ECHO_CONTEXT_MARGIN_MS))?;
        let lo = to_i64(start_ms.saturating_sub(crate::meeting_echo::ECHO_CONTEXT_MARGIN_MS))?;
        self.with_connection(|connection| {
            let mut statement = connection
                .prepare(
                    "SELECT id, session_id, speaker, remote_speaker_id, sequence, start_ms, end_ms, status, text, audio_relative_path IS NOT NULL, error_code
                     FROM meeting_segments WHERE session_id=? AND start_ms<=? AND end_ms>=? AND EXISTS (SELECT 1 FROM meeting_sessions s WHERE s.id=session_id AND s.deleted_at_ms IS NULL) ORDER BY start_ms ASC, id ASC",
                )
                .map_err(db_error)?;
            let mut segments = statement
                .query_map(params![session_id, hi, lo], row_to_segment)
                .map_err(db_error)?
                .collect::<Result<Vec<_>, _>>()
                .map_err(db_error)?;
            crate::meeting_echo::mark_speaker_echoes(&mut segments);
            Ok(segments)
        })
    }

    pub fn workspace(&self, id: &str) -> Result<MeetingWorkspace, String> {
        self.with_checked(|connection| {
            let transaction = connection.transaction().map_err(db_error)?;
            let detail = self.detail_on(&transaction, id)?;
            let stored_review = transaction
                .query_row(
                    "SELECT revision, based_on_artifact_revision, me_label, them_label, review_json
                 FROM meeting_reviews WHERE session_id=?",
                    [id],
                    |row| {
                        Ok((
                            row.get::<_, i64>(0)?,
                            row.get::<_, Option<i64>>(1)?,
                            row.get::<_, String>(2)?,
                            row.get::<_, String>(3)?,
                            row.get::<_, Option<String>>(4)?,
                        ))
                    },
                )
                .optional()
                .map_err(db_error)?;
            let (labels, review) = match stored_review {
                Some((revision, based_on, me, them, _legacy_json)) => {
                    let labels =
                        meeting_review::validate_labels(MeetingSpeakerLabels { me, them })?;
                    let review = SavedMeetingReview {
                        revision: to_u64(revision).map_err(db_error)?,
                        based_on_generated_revision: based_on
                            .map(to_u64)
                            .transpose()
                            .map_err(db_error)?,
                        document: None,
                    };
                    (labels, Some(review))
                }
                None => (MeetingSpeakerLabels::default(), None),
            };
            let mut statement = transaction
                .prepare(
                    "SELECT speaker_id, label FROM meeting_remote_speakers
                 WHERE session_id=? ORDER BY speaker_id ASC",
                )
                .map_err(db_error)?;
            let remote_speakers = statement
                .query_map([id], |row| {
                    Ok(RemoteSpeakerLabel {
                        speaker_id: to_u32(row.get(0)?)?,
                        label: row.get(1)?,
                    })
                })
                .map_err(db_error)?
                .collect::<Result<Vec<_>, _>>()
                .map_err(db_error)?;
            Ok(MeetingWorkspace {
                session: detail.session,
                segments: detail.segments,
                labels,
                remote_speakers,
                generated: None,
                review,
                active_document: None,
                active_origin: None,
            })
        })
    }

    pub fn apply_remote_speakers(
        &self,
        session_id: &str,
        assignments: &[(i64, u32)],
    ) -> Result<(), String> {
        if !valid_session_id(session_id)
            || assignments
                .iter()
                .any(|(_, speaker_id)| !(1..=32).contains(speaker_id))
        {
            return Err("The remote speaker assignments are invalid.".to_string());
        }
        let mut segment_ids = std::collections::HashSet::with_capacity(assignments.len());
        if assignments
            .iter()
            .any(|(segment_id, _)| !segment_ids.insert(*segment_id))
        {
            return Err("The remote speaker assignments contain a duplicate segment.".to_string());
        }

        let mut connection = self.open_checked()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let status = transaction
            .query_row(
                "SELECT status FROM meeting_sessions WHERE id=? AND deleted_at_ms IS NULL",
                [session_id],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(db_error)?;
        if status.as_deref() != Some("complete") {
            return Err("Remote speakers can be applied only to a completed meeting.".to_string());
        }
        let existing: i64 = transaction
            .query_row(
                "SELECT COUNT(*) FROM meeting_segments
                 WHERE session_id=? AND remote_speaker_id IS NOT NULL",
                [session_id],
                |row| row.get(0),
            )
            .map_err(db_error)?;
        if existing != 0 {
            return Err("Remote speakers were already applied to this meeting.".to_string());
        }

        let speaker_ids = assignments
            .iter()
            .map(|(_, speaker_id)| *speaker_id)
            .collect::<std::collections::BTreeSet<_>>();
        for speaker_id in speaker_ids {
            transaction
                .execute(
                    "INSERT INTO meeting_remote_speakers(session_id, speaker_id, label)
                     VALUES (?, ?, ?)",
                    params![session_id, speaker_id, format!("Speaker {speaker_id}")],
                )
                .map_err(db_error)?;
        }
        for (segment_id, speaker_id) in assignments {
            let changed = transaction
                .execute(
                    "UPDATE meeting_segments SET remote_speaker_id=?
                     WHERE id=? AND session_id=? AND speaker='them'
                       AND status='final' AND remote_speaker_id IS NULL",
                    params![speaker_id, segment_id, session_id],
                )
                .map_err(db_error)?;
            if changed != 1 {
                return Err(
                    "A remote speaker assignment does not belong to this completed meeting."
                        .to_string(),
                );
            }
        }
        transaction.commit().map_err(db_error)
    }

    pub fn rename_remote_speaker(
        &self,
        session_id: &str,
        speaker_id: u32,
        label: &str,
    ) -> Result<MeetingWorkspace, String> {
        if !valid_session_id(session_id) || !(1..=32).contains(&speaker_id) {
            return Err("The remote speaker label is invalid.".to_string());
        }
        let label = meeting_review::validate_remote_speaker_label(label)?;
        let mut connection = self.open_checked()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let changed = transaction
            .execute(
                "UPDATE meeting_remote_speakers SET label=?
                 WHERE session_id=? AND speaker_id=? AND EXISTS (SELECT 1 FROM meeting_sessions s WHERE s.id=session_id AND s.deleted_at_ms IS NULL)",
                params![label, session_id, speaker_id],
            )
            .map_err(db_error)?;
        if changed != 1 {
            return Err("The remote speaker no longer exists in this meeting.".to_string());
        }
        transaction.commit().map_err(db_error)?;
        self.workspace(session_id)
    }

    #[cfg(test)]
    pub fn save_artifact(
        &self,
        session_id: &str,
        artifact: &crate::meeting_artifact::MeetingArtifactV1,
        runtime_ms: u64,
        peak_rss_mb: u64,
    ) -> Result<(), String> {
        if !valid_session_id(session_id) {
            return Err(storage_error());
        }
        let json = serde_json::to_string(artifact).map_err(|_| storage_error())?;
        let mut connection = self.open_checked()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        transaction
            .execute(
                "INSERT INTO meeting_artifacts(session_id, artifact_json, created_at_ms, runtime_ms, peak_rss_mb, revision)
                 VALUES(?,?,?,?,?,1)
                 ON CONFLICT(session_id) DO UPDATE SET artifact_json=excluded.artifact_json, created_at_ms=excluded.created_at_ms, runtime_ms=excluded.runtime_ms, peak_rss_mb=excluded.peak_rss_mb, revision=meeting_artifacts.revision+1",
                params![session_id, json, to_i64(now_ms())?, to_i64(runtime_ms)?, to_i64(peak_rss_mb)?],
            )
            .map_err(db_error)?;
        super::search::refresh_document_index(&transaction, session_id).map_err(db_error)?;
        transaction.commit().map_err(db_error)
    }

    /// Save speaker labels without reading, rewriting, or indexing legacy derived content.
    pub fn save_review(
        &self,
        request: SaveMeetingReviewRequest,
    ) -> Result<MeetingWorkspace, String> {
        let session_id = request.session_id.trim();
        if !valid_session_id(session_id)
            || !matches!(request.base, ReviewEditBase::LabelsOnly)
            || request.document.is_some()
            || !request.new_claims.is_empty()
        {
            return Err("Only meeting speaker labels can be edited.".into());
        }
        let labels = meeting_review::validate_labels(request.labels)?;
        self.workspace(session_id)?;
        let mut connection = self.open_checked()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let revision = transaction
            .query_row(
                "SELECT revision FROM meeting_reviews WHERE session_id=?",
                [session_id],
                |row| row.get::<_, i64>(0),
            )
            .optional()
            .map_err(db_error)?
            .map(to_u64)
            .transpose()
            .map_err(db_error)?;
        if revision != request.expected_review_revision {
            return Err("The speaker labels changed. Reload and try again.".into());
        }
        let next_revision = revision.unwrap_or(0).saturating_add(1);
        transaction.execute(
            "INSERT INTO meeting_reviews(session_id, revision, me_label, them_label, updated_at_ms)
             VALUES(?,?,?,?,?) ON CONFLICT(session_id) DO UPDATE SET revision=excluded.revision,
             me_label=excluded.me_label, them_label=excluded.them_label, updated_at_ms=excluded.updated_at_ms",
            params![session_id, to_i64(next_revision)?, labels.me, labels.them, to_i64(now_ms())?],
        ).map_err(db_error)?;
        transaction.commit().map_err(db_error)?;
        self.workspace(session_id)
    }

    pub fn trash_session(&self, id: &str, now: u64) -> Result<(), String> {
        crate::meeting_audio::validate_session_id(id)?;
        self.with_checked(|connection| {
            let changed = connection.execute(
                "UPDATE meeting_sessions SET deleted_at_ms=? WHERE id=? AND deleted_at_ms IS NULL AND status!='active'",
                params![to_i64(now)?, id],
            ).map_err(db_error)?;
            if changed == 0 {
                return Err("Only a stopped meeting can be moved to Trash.".into());
            }
            Ok(())
        })?;
        crate::meeting_audio::revoke_audio_reads();
        Ok(())
    }

    pub fn restore_session(&self, id: &str, now: u64) -> Result<(), String> {
        crate::meeting_audio::validate_session_id(id)?;
        self.with_checked(|connection| {
            let changed = connection.execute(
                "UPDATE meeting_sessions SET deleted_at_ms=NULL, restored_at_ms=? WHERE id=? AND deleted_at_ms>?",
                params![to_i64(now)?, id, trash_cutoff(now)?],
            ).map_err(db_error)?;
            if changed == 0 {
                return Err("The meeting is no longer available in Trash.".into());
            }
            Ok(())
        })
    }

    pub fn list_trash(&self, now: u64) -> Result<Vec<TrashedMeeting>, String> {
        self.with_checked(|connection| {
        let mut statement = connection.prepare(
            "SELECT s.id, s.started_at_ms, s.deleted_at_ms, s.title,
                COALESCE((SELECT substr(g.text, 1, 240) FROM meeting_segments g
                  WHERE g.session_id=s.id AND g.status='final' AND g.text!=''
                  ORDER BY g.start_ms, g.id LIMIT 1), '')
             FROM meeting_sessions s WHERE s.deleted_at_ms>? ORDER BY s.deleted_at_ms DESC, s.id DESC",
        ).map_err(db_error)?;
        let rows = statement
            .query_map([trash_cutoff(now)?], |row| {
                Ok(TrashedMeeting {
                    id: row.get(0)?,
                    started_at_ms: to_u64(row.get(1)?)?,
                    deleted_at_ms: to_u64(row.get(2)?)?,
                    title: row.get(3)?,
                    preview: row.get(4)?,
                })
            })
            .map_err(db_error)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(db_error)
        })
    }

    pub fn delete_trashed_session(&self, id: &str) -> Result<(), String> {
        if self.hard_delete(id, Some(i64::MAX))? {
            Ok(())
        } else {
            Err("The meeting is no longer in Trash.".into())
        }
    }

    /// A cutoff of None empties Trash. The hard delete rechecks the cutoff in
    /// its write transaction so a concurrent restore cannot lose its audio.
    pub fn purge_trash(&self, now: Option<u64>) -> Result<(), String> {
        let cutoff = now.map(trash_cutoff).transpose()?.unwrap_or(i64::MAX);
        // Usually nothing has expired. Ask the already validated connection
        // before paying for a second full integrity check.
        if self.skip_unchanged_backup
            && !self.with_connection(|connection| {
                connection
                    .query_row(
                        "SELECT EXISTS(SELECT 1 FROM meeting_sessions WHERE deleted_at_ms<=?)",
                        [cutoff],
                        |row| row.get::<_, bool>(0),
                    )
                    .map_err(db_error)
            })?
        {
            return Ok(());
        }
        let mut connection = self.open_checked()?;
        let ids = {
            let mut statement = connection
                .prepare("SELECT id FROM meeting_sessions WHERE deleted_at_ms<=?")
                .map_err(db_error)?;
            let ids = statement
                .query_map([cutoff], |row| row.get::<_, String>(0))
                .map_err(db_error)?
                .collect::<Result<Vec<_>, _>>()
                .map_err(db_error)?;
            ids
        };
        let mut result = Ok(());
        for id in ids {
            if let Err(error) = self.hard_delete_on(&mut connection, &id, Some(cutoff)) {
                result = Err(error);
            }
        }
        result
    }

    #[cfg(test)]
    pub fn delete_session(&self, id: &str) -> Result<(), String> {
        if self.hard_delete(id, None)? {
            Ok(())
        } else {
            Err("The meeting transcript no longer exists.".into())
        }
    }

    fn hard_delete(&self, id: &str, trash_cutoff: Option<i64>) -> Result<bool, String> {
        let mut connection = self.open_checked()?;
        self.hard_delete_on(&mut connection, id, trash_cutoff)
    }

    fn hard_delete_on(
        &self,
        connection: &mut Connection,
        id: &str,
        trash_cutoff: Option<i64>,
    ) -> Result<bool, String> {
        crate::meeting_audio::validate_session_id(id)?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let exists: bool = transaction.query_row(
            "SELECT EXISTS(SELECT 1 FROM meeting_sessions WHERE id=?1 AND (?2 IS NULL OR deleted_at_ms<=?2))",
            params![id, trash_cutoff], |row| row.get(0),
        ).map_err(db_error)?;
        if !exists {
            return Ok(false);
        }
        crate::meeting_audio::revoke_audio_reads();
        let paths = audio_paths_for_session(&transaction, id)?;
        transaction
            .execute("DELETE FROM meeting_segments_fts WHERE session_id=?", [id])
            .map_err(db_error)?;
        transaction
            .execute("DELETE FROM meeting_sessions_fts WHERE session_id=?", [id])
            .map_err(db_error)?;
        transaction
            .execute("DELETE FROM meeting_review_fts WHERE session_id=?", [id])
            .map_err(db_error)?;
        transaction
            .execute("DELETE FROM meeting_sessions WHERE id=?", [id])
            .map_err(db_error)?;
        let mut audio_error = None;
        for relative in paths {
            if let Err(error) = crate::meeting_audio::remove_owned_audio(&self.root, id, &relative)
            {
                audio_error = Some(error);
            }
        }
        if let Some(error) = audio_error {
            return Err(error);
        }
        crate::meeting_audio::remove_empty_session_audio(&self.root, id)?;
        self.remove_recovery_copies(false)?;
        transaction.commit().map_err(db_error)?;
        Ok(true)
    }

    pub fn delete_all(&self) -> Result<(), String> {
        crate::meeting_audio::revoke_audio_reads();
        let mut connection = self.open_checked()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        transaction
            .execute_batch(
                "DELETE FROM meeting_segments_fts; DELETE FROM meeting_sessions_fts; DELETE FROM meeting_review_fts; DELETE FROM meeting_sessions;",
            )
            .map_err(db_error)?;
        let audio_root = self.root.join("audio");
        match fs::symlink_metadata(&audio_root) {
            Ok(metadata) if metadata.file_type().is_symlink() => return Err("The meeting audio folder could not be removed safely. History remains available so you can retry deletion.".into()),
            Ok(_) => {
                let _directory = crate::platform::open_no_symlinks(&audio_root, libc::O_DIRECTORY | libc::O_CLOEXEC)
                    .map_err(|_| "The meeting audio folder could not be removed safely.".to_string())?;
                fs::remove_dir_all(&audio_root).map_err(|_| "Some retained audio could not be removed. History remains available so you can retry deletion.".to_string())?;
            },
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {},
            Err(_) => return Err("The meeting audio folder could not be removed. History remains available so you can retry deletion.".into()),
        }
        fs::create_dir_all(audio_root).map_err(|_| storage_error())?;
        self.remove_recovery_copies(true)?;
        transaction.commit().map_err(db_error)?;
        connection
            .execute_batch("PRAGMA wal_checkpoint(TRUNCATE); VACUUM;")
            .map_err(db_error)
    }

    pub fn prune(
        &self,
        retention_days: Option<u32>,
        max_sessions: u32,
        mut invalidate: impl FnMut(&str),
    ) -> Result<u64, String> {
        self.prune_at(retention_days, max_sessions, now_ms(), &mut invalidate)
    }

    fn prune_at(
        &self,
        retention_days: Option<u32>,
        max_sessions: u32,
        now: u64,
        mut invalidate: impl FnMut(&str),
    ) -> Result<u64, String> {
        let ids = self.with_checked(|connection| {
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let cutoff = retention_days
            .filter(|days| *days > 0)
            .map(|days| now.saturating_sub(u64::from(days) * DAY_MS))
            .map(to_i64)
            .transpose()?;
        let ids = {
            let mut statement = transaction.prepare(
                "UPDATE meeting_sessions SET deleted_at_ms=?1 WHERE id IN (
                   SELECT id FROM meeting_sessions WHERE deleted_at_ms IS NULL AND status!='active'
                     AND COALESCE(restored_at_ms, started_at_ms) < ?2
                   UNION
                   SELECT id FROM (
                      SELECT id FROM meeting_sessions WHERE deleted_at_ms IS NULL AND status!='active'
                      ORDER BY COALESCE(restored_at_ms, started_at_ms) DESC, restored_at_ms DESC, started_at_ms DESC, id DESC
                      LIMIT -1 OFFSET ?3
                   )
                 ) RETURNING id",
            ).map_err(db_error)?;
            let ids = statement
                .query_map(params![to_i64(now)?, cutoff, max_sessions], |row| {
                    row.get::<_, String>(0)
                })
                .map_err(db_error)?
                .collect::<Result<Vec<_>, _>>()
                .map_err(db_error)?;
            ids
        };
        transaction.commit().map_err(db_error)?;
        Ok(ids)
        })?;
        if !ids.is_empty() {
            crate::meeting_audio::revoke_audio_reads();
        }
        for id in &ids {
            invalidate(id);
        }
        Ok(ids.len() as u64)
    }

    // A recovery snapshot predates the deletion and could resurrect a purged
    // record. Discard these snapshots; startup will take a fresh one.
    fn remove_recovery_copies(&self, include_quarantine: bool) -> Result<(), String> {
        for path in backup_files_newest_first(&self.root.join("backups"))?
            .into_iter()
            .chain(if include_quarantine {
                directory_files_newest_first(&self.root.join("quarantine"))?
            } else {
                Vec::new()
            })
        {
            fs::remove_file(&path).map_err(|_| storage_error())?;
            remove_sidecars(&path);
        }
        let _ = fs::remove_file(self.backup_fingerprint_path());
        Ok(())
    }

    fn open_raw(&self) -> Result<Connection, String> {
        crate::sqlite_support::open_raw(&self.db_path).map_err(|_| storage_error())
    }

    fn with_connection<T>(
        &self,
        f: impl FnOnce(&mut Connection) -> Result<T, String>,
    ) -> Result<T, String> {
        let mut guard = self.lock_connection();
        if guard.is_none() {
            *guard = Some(CachedConnection::just_checked(self.open_checked()?));
        }
        let result = f(&mut guard.as_mut().expect("connection initialized").connection);
        let drop_connection = if self.reuse_checked.load(Ordering::Relaxed) {
            is_storage_failure(&result)
        } else {
            result.is_err()
        };
        if drop_connection {
            *guard = None;
        }
        result
    }

    fn lock_connection(&self) -> MutexGuard<'_, Option<CachedConnection>> {
        self.conn
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Run `f` on its own connection after a full integrity check, whose cost
    /// grows with the whole history. With `reuse_checked` on, run it on the
    /// shared connection instead while that connection can be trusted.
    ///
    /// `f` may hold the shared connection's lock, so it must not call another
    /// repository method or a caller's callback.
    fn with_checked<T>(
        &self,
        f: impl FnOnce(&mut Connection) -> Result<T, String>,
    ) -> Result<T, String> {
        if !self.reuse_checked.load(Ordering::Relaxed) {
            return f(&mut self.open_checked()?);
        }
        // Opening a missing database would create an empty one, which the next
        // launch would accept instead of restoring a backup.
        if !self.db_path.exists() {
            return Err(storage_error());
        }
        let mut guard = self.lock_connection();
        if guard
            .as_ref()
            .is_some_and(|cached| crate::sqlite_support::has_moved(&cached.connection))
        {
            *guard = None;
        }
        if guard.is_none() {
            *guard = Some(CachedConnection::just_checked(self.open_checked()?));
        }
        let cached = guard.as_mut().expect("connection initialized");
        if cached.recheck_at.is_some_and(|due| Instant::now() >= due) {
            cached.recheck_at = self.start_recheck();
        }
        if cached.recheck_at.is_some() {
            let result = f(&mut cached.connection);
            if is_storage_failure(&result) {
                // Keep the connection open: closing the last one deletes the WAL
                // files, and a full disk could not recreate them even to read.
                cached.recheck_at = None;
            }
            return result;
        }
        drop(guard);
        let mut connection = self.open_checked()?;
        let result = f(&mut connection);
        if !is_storage_failure(&result) {
            *self.lock_connection() = Some(CachedConnection::just_checked(connection));
        }
        result
    }

    /// Start the background check and return when the next one is due.
    fn start_recheck(&self) -> Option<Instant> {
        let repository = self.clone();
        std::thread::Builder::new()
            .name("meeting-recheck".into())
            .spawn(move || repository.recheck())
            .ok()
            .map(|_| Instant::now() + RECHECK_AFTER)
    }

    /// Check the database on a separate connection, so live segment writes do
    /// not wait. A failure sends later [`Self::with_checked`] calls back to a
    /// check per call; the live writer keeps its connection, as it does today.
    fn recheck(&self) {
        if !self.db_path.exists() || self.open_checked().is_err() {
            tracing::warn!(target: "meeting", "Meeting database recheck failed");
            if let Some(cached) = self.lock_connection().as_mut() {
                cached.recheck_at = None;
            }
        }
    }

    fn open_checked(&self) -> Result<Connection, String> {
        #[cfg(test)]
        CHECKED_OPENS.with(|count| count.set(count.get() + 1));
        let connection = self.open_raw()?;
        configure_connection(&connection).map_err(db_error)?;
        migrations::quick_check(&connection).map_err(migrations::MeetingDatabaseError::message)?;
        migrations::validate_schema(&connection)
            .map_err(migrations::MeetingDatabaseError::message)?;
        Ok(connection)
    }

    fn create_backup(&self, source: &Connection, version: u32) -> Result<(), String> {
        let path = self.root.join("backups").join(format!(
            "meetings-v{version}-{}-{}.sqlite3",
            now_ms(),
            uuid::Uuid::new_v4()
        ));
        let source_before = self
            .skip_unchanged_backup
            .then(|| self.source_fingerprint());
        source.backup(MAIN_DB, &path, None).map_err(db_error)?;
        let check = Connection::open(&path).map_err(db_error)?;
        check
            .pragma_update(None, "journal_mode", "DELETE")
            .map_err(db_error)?;
        migrations::quick_check(&check).map_err(migrations::MeetingDatabaseError::message)?;
        migrations::validate_supported_schema(&check)
            .map_err(migrations::MeetingDatabaseError::message)?;
        drop(check);
        fs::File::open(&path)
            .and_then(|file| file.sync_all())
            .map_err(|_| storage_error())?;
        fs::File::open(self.root.join("backups"))
            .and_then(|directory| directory.sync_all())
            .map_err(|_| storage_error())?;
        for old in backup_files_newest_first(&self.root.join("backups"))?
            .into_iter()
            .skip(MAX_BACKUPS)
        {
            let _ = fs::remove_file(&old);
            remove_sidecars(&old);
        }
        // Another instance may commit and checkpoint during the copy. Only vouch
        // for a backup whose source stayed the same throughout.
        let source_unchanged = source_before
            .is_none_or(|before| before.is_some() && before == self.source_fingerprint());
        if version == MEETING_STORE_SCHEMA_VERSION && source_unchanged {
            if let Some(fingerprint) = self.compute_backup_fingerprint(&path) {
                let _ = fs::write(self.backup_fingerprint_path(), fingerprint);
            }
        }
        Ok(())
    }

    fn backup_fingerprint_path(&self) -> PathBuf {
        self.root.join("backups").join(".backup-fingerprint")
    }

    fn compute_backup_fingerprint(&self, backup_path: &Path) -> Option<Vec<u8>> {
        let mut out = self.source_fingerprint()?;
        out.extend_from_slice(backup_path.file_name()?.to_str()?.as_bytes());
        // Skipping is now the common case, so notice a damaged newest backup too.
        if self.skip_unchanged_backup {
            let backup = fs::metadata(backup_path).ok()?;
            out.extend_from_slice(&backup.len().to_le_bytes());
            out.extend_from_slice(&modified_nanos(&backup).to_le_bytes());
        }
        Some(out)
    }

    /// Identifies the database file's content, or `None` while a WAL holds more.
    fn source_fingerprint(&self) -> Option<Vec<u8>> {
        use std::io::Read;
        let wal_path = crate::sqlite_support::sidecar_path(&self.db_path, "-wal");
        if let Ok(meta) = fs::metadata(&wal_path) {
            if meta.len() > 0 {
                return None;
            }
        }
        let db_meta = fs::metadata(&self.db_path).ok()?;
        let mut header = [0_u8; 100];
        let mut file = fs::File::open(&self.db_path).ok()?;
        file.read_exact(&mut header).ok()?;
        let mut out = Vec::with_capacity(256);
        out.extend_from_slice(&MEETING_STORE_SCHEMA_VERSION.to_le_bytes());
        out.extend_from_slice(&db_meta.len().to_le_bytes());
        out.extend_from_slice(&modified_nanos(&db_meta).to_le_bytes());
        out.extend_from_slice(&header);
        Some(out)
    }

    fn startup_backup_is_current(&self) -> Result<bool, String> {
        let backups = backup_files_newest_first(&self.root.join("backups"))?;
        let Some(newest) = backups.first() else {
            return Ok(false);
        };
        let Ok(stored) = fs::read(self.backup_fingerprint_path()) else {
            return Ok(false);
        };
        let Some(current) = self.compute_backup_fingerprint(newest) else {
            return Ok(false);
        };
        Ok(stored == current)
    }

    fn recover_corrupt_database(
        &self,
        lease: &InitializationLease,
    ) -> Result<InitializationOutcome, String> {
        let mut candidate = None;
        for backup in backup_files_newest_first(&self.root.join("backups"))? {
            if let Some(restored) = RecoveryCandidate::from_backup(lease, &backup)? {
                candidate = Some(restored);
                break;
            }
        }
        self.quarantine_live_database(lease)?;
        if let Some(candidate) = candidate {
            candidate.publish(&self.db_path, lease)?;
            Ok(InitializationOutcome::Recovered)
        } else {
            Ok(InitializationOutcome::Reinitialized)
        }
    }

    fn quarantine_live_database(&self, _lease: &InitializationLease) -> Result<(), String> {
        let quarantine = self.root.join("quarantine").join(format!(
            "meetings-corrupt-{}-{}.sqlite3",
            now_ms(),
            uuid::Uuid::new_v4()
        ));
        // Move sidecars first so an interrupted quarantine still leaves the main
        // database present. Missing-main recovery also retries the same backups.
        // Drop any cached connection only after renaming so SQLite's close-time
        // WAL cleanup cannot delete the sidecar evidence before quarantine.
        crate::sqlite_support::quarantine_with_sidecars(&self.db_path, &quarantine)
            .map_err(|_| storage_error())?;
        *self.lock_connection() = None;
        fs::File::open(self.root.join("quarantine"))
            .and_then(|directory| directory.sync_all())
            .map_err(|_| storage_error())?;
        fs::File::open(&self.root)
            .and_then(|directory| directory.sync_all())
            .map_err(|_| storage_error())?;
        Ok(())
    }

    fn sweep_orphan_audio(&self) -> Result<(), String> {
        let audio_root = self.root.join("audio");
        let files = walk_files(&audio_root)?;
        if files.is_empty() {
            return Ok(());
        }
        let owned = self.with_connection(|connection| {
            let mut statement = connection
                .prepare("SELECT audio_relative_path FROM meeting_segments WHERE audio_relative_path IS NOT NULL")
                .map_err(db_error)?;
            let owned = statement
                .query_map([], |row| row.get::<_, String>(0))
                .map_err(db_error)?
                .collect::<Result<std::collections::HashSet<_>, _>>()
                .map_err(db_error)?;
            Ok(owned)
        })?;
        for entry in files {
            let Ok(relative) = entry.strip_prefix(&self.root) else {
                continue;
            };
            let relative = relative.to_string_lossy().replace('\\', "/");
            if !owned.contains(&relative) {
                let _ = fs::remove_file(entry);
            }
        }
        Ok(())
    }
}

fn configure_connection(connection: &Connection) -> rusqlite::Result<()> {
    crate::sqlite_support::configure_connection(
        connection,
        &crate::sqlite_support::PragmaOptions::STANDARD,
    )?;
    // 512 KiB of page cache, like `performance_metrics`, not SQLite's 2 MiB.
    connection.pragma_update(None, "cache_size", -512)
}

fn modified_nanos(metadata: &fs::Metadata) -> u128 {
    metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map_or(0, |duration| duration.as_nanos())
}

/// Best effort: move every committed WAL frame into the database file and empty
/// the WAL. Gives up at once if another connection is in the way. The drive
/// cache is flushed before the WAL goes away, because plain `fsync` on macOS
/// does not order the two across a power loss.
fn truncate_wal(connection: &Connection) {
    let _ = connection.busy_timeout(std::time::Duration::ZERO);
    if connection
        .pragma_update(None, "checkpoint_fullfsync", true)
        .is_ok()
    {
        let _ = connection.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()));
    }
    let _ = connection.pragma_update(None, "checkpoint_fullfsync", false);
    let _ = connection.busy_timeout(crate::sqlite_support::PragmaOptions::STANDARD.busy_timeout);
}

fn row_to_session(row: &rusqlite::Row<'_>) -> rusqlite::Result<MeetingSession> {
    let started_at_ms = to_u64(row.get(1)?)?;
    let ended_at_ms = row.get::<_, Option<i64>>(2)?.map(to_u64).transpose()?;
    let duration_ms = ended_at_ms
        .unwrap_or_else(now_ms)
        .saturating_sub(started_at_ms);
    let title = row.get::<_, Option<String>>(11)?;
    let title_source = row
        .get::<_, Option<String>>(12)?
        .map(|value| MeetingTitleSource::from_db(&value))
        .transpose()?;
    let attendees = serde_json::from_str::<Vec<String>>(&row.get::<_, String>(13)?)
        .map_err(|_| rusqlite::Error::InvalidQuery)?;
    if title.is_some() != title_source.is_some()
        || title
            .as_deref()
            .is_some_and(|value| !valid_stored_metadata_text(value, MAX_MEETING_TITLE_CHARS))
        || attendees.len() > MAX_MEETING_ATTENDEES
        || attendees
            .iter()
            .any(|value| !valid_stored_metadata_text(value, MAX_MEETING_ATTENDEE_CHARS))
    {
        return Err(rusqlite::Error::InvalidQuery);
    }
    Ok(MeetingSession {
        id: row.get(0)?,
        title,
        title_source,
        attendees,
        started_at_ms,
        ended_at_ms,
        status: MeetingSessionStatus::from_db(&row.get::<_, String>(3)?)?,
        model_name: row.get(4)?,
        language: row.get(5)?,
        smart_punctuation: row.get(6)?,
        retain_audio: row.get(7)?,
        duration_ms,
        segment_count: to_u64(row.get(8)?)?,
        preview: row.get(9)?,
        error_code: row.get(10)?,
    })
}

/// Unary `+` keeps `status` out of index selection for the segment count.
/// Otherwise SQLite, which has no statistics here, picks the `(status, id)` index
/// and reads every final segment in the database for each meeting.
fn session_query() -> &'static str {
    "SELECT s.id, s.started_at_ms, s.ended_at_ms, s.status, s.model_name, s.language, s.smart_punctuation, s.retain_audio,
            (SELECT COUNT(*) FROM meeting_segments g WHERE g.session_id=s.id AND +g.status='final'),
            COALESCE((SELECT substr(text, 1, 240) FROM meeting_segments g WHERE g.session_id=s.id AND g.status='final' AND text!='' ORDER BY start_ms ASC, id ASC LIMIT 1), ''),
            s.error_code, s.title, s.title_source, s.attendees_json
     FROM meeting_sessions s"
}

fn validate_optional_metadata_text(
    value: Option<String>,
    maximum_chars: usize,
    message: &str,
) -> Result<Option<String>, String> {
    value
        .map(|value| validate_required_metadata_text(value, maximum_chars, message))
        .transpose()
}

fn validate_required_metadata_text(
    value: String,
    maximum_chars: usize,
    message: &str,
) -> Result<String, String> {
    let value = value.trim();
    if !valid_stored_metadata_text(value, maximum_chars) {
        Err(message.to_string())
    } else {
        Ok(value.to_string())
    }
}

fn valid_stored_metadata_text(value: &str, maximum_chars: usize) -> bool {
    !value.is_empty()
        && value.trim() == value
        && value.chars().count() <= maximum_chars
        && !value.chars().any(char::is_control)
}

fn session_by_id(connection: &Connection, id: &str) -> Result<Option<MeetingSession>, String> {
    let sql = format!(
        "{} WHERE s.id=? AND s.deleted_at_ms IS NULL",
        session_query()
    );
    connection
        .query_row(&sql, [id], row_to_session)
        .optional()
        .map_err(db_error)
}

fn row_to_segment(row: &rusqlite::Row<'_>) -> rusqlite::Result<MeetingSegment> {
    Ok(MeetingSegment {
        id: row.get(0)?,
        session_id: row.get(1)?,
        speaker: MeetingSpeaker::from_db(&row.get::<_, String>(2)?)?,
        remote_speaker_id: row.get::<_, Option<i64>>(3)?.map(to_u32).transpose()?,
        sequence: to_u64(row.get(4)?)?,
        start_ms: to_u64(row.get(5)?)?,
        end_ms: to_u64(row.get(6)?)?,
        status: MeetingSegmentStatus::from_db(&row.get::<_, String>(7)?)?,
        text: row.get(8)?,
        audio_available: row.get(9)?,
        error_code: row.get(10)?,
        echo_of_segment_id: None,
    })
}

fn fts_query(query: &str) -> Result<String, String> {
    let tokens = query
        .split_whitespace()
        .filter(|token| !token.is_empty())
        .take(16)
        .map(|token| format!("\"{}\"", token.replace('"', "\"\"")))
        .collect::<Vec<_>>();
    if tokens.is_empty() || query.len() > 512 {
        return Err("Enter a shorter meeting search.".to_string());
    }
    Ok(tokens.join(" AND "))
}

fn audio_paths_for_session(connection: &Connection, id: &str) -> Result<Vec<String>, String> {
    let mut statement = connection
        .prepare("SELECT audio_relative_path FROM meeting_segments WHERE session_id=? AND audio_relative_path IS NOT NULL")
        .map_err(db_error)?;
    let paths = statement
        .query_map([id], |row| row.get(0))
        .map_err(db_error)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(db_error)?;
    Ok(paths)
}

fn remove_sidecars(path: &Path) {
    crate::sqlite_support::remove_sidecars_best_effort(path);
}

fn backup_files_newest_first(path: &Path) -> Result<Vec<PathBuf>, String> {
    Ok(directory_files_newest_first(path)?
        .into_iter()
        .filter(|path| {
            path.extension()
                .is_some_and(|extension| extension == "sqlite3")
        })
        .collect())
}

fn directory_files_newest_first(path: &Path) -> Result<Vec<PathBuf>, String> {
    crate::sqlite_support::newest_first(path).map_err(|_| storage_error())
}

fn walk_files(root: &Path) -> Result<Vec<PathBuf>, String> {
    let mut files = Vec::new();
    if !root.exists() {
        return Ok(files);
    }
    let mut directories = vec![root.to_path_buf()];
    while let Some(directory) = directories.pop() {
        for entry in fs::read_dir(directory).map_err(|_| storage_error())? {
            let entry = entry.map_err(|_| storage_error())?;
            let file_type = entry.file_type().map_err(|_| storage_error())?;
            let path = entry.path();
            if file_type.is_dir() {
                directories.push(path);
            } else if file_type.is_file() || file_type.is_symlink() {
                files.push(path);
            }
        }
    }
    Ok(files)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::UNIX_EPOCH;
    use tempfile::TempDir;

    fn repository() -> (TempDir, MeetingRepository) {
        let temp = TempDir::new().unwrap();
        let (repository, _) =
            MeetingRepository::initialize(temp.path().canonicalize().unwrap()).unwrap();
        (temp, repository)
    }

    fn finish_fixture_with_audio(repository: &MeetingRepository, id: &str) -> PathBuf {
        repository
            .create_session(id, "base.en", "en", true, true)
            .unwrap();
        let relative = format!("audio/{id}/me-00000000.wav");
        let path = repository.root().join(&relative);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let mut writer = hound::WavWriter::create(
            &path,
            hound::WavSpec {
                channels: 1,
                sample_rate: 16_000,
                bits_per_sample: 16,
                sample_format: hound::SampleFormat::Int,
            },
        )
        .unwrap();
        for _ in 0..16_000 {
            writer.write_sample(0_i16).unwrap();
        }
        writer.finalize().unwrap();
        let segment = repository
            .insert_pending_segment(id, MeetingSpeaker::Me, 0, 0, 1_000, &relative)
            .unwrap();
        repository
            .finalize_segment(segment, "synthetic comet", true)
            .unwrap();
        repository
            .finish_session(id, MeetingSessionStatus::Complete, None)
            .unwrap();
        path
    }

    #[test]
    fn trash_hides_meeting_reads_and_restore_keeps_audio_and_chronology() {
        let (_temp, repository) = repository();
        let path = finish_fixture_with_audio(&repository, "audio-fixture");
        let before = repository.workspace("audio-fixture").unwrap();
        let segment = before.segments[0].id;
        let now = 100 * DAY_MS;
        let export = || -> Result<String, String> {
            let workspace = repository.workspace("audio-fixture")?;
            crate::meeting_review::render_export(
                &workspace,
                crate::meeting_review::MeetingReviewExportFormat::Markdown,
            )
        };
        assert!(export().unwrap().contains("synthetic comet"));
        repository.trash_session("audio-fixture", now).unwrap();
        assert_eq!(repository.status().unwrap().session_count, 0);
        assert_eq!(repository.list_sessions(None, 0, 10).unwrap().total, 0);
        let search = repository.list_sessions(Some("comet"), 0, 10).unwrap();
        assert_eq!(search.total, 0);
        assert!(search.search_matches.is_empty());
        assert!(repository.workspace("audio-fixture").is_err());
        assert!(export().is_err());
        let manifest = repository.audio_manifest(
            "audio-fixture",
            0,
            crate::meeting_audio::PlaybackChannel::All,
            None,
            20,
        );
        assert!(!matches!(
            manifest,
            Ok(crate::meeting_audio::AudioManifest::Available { .. })
        ));
        assert!(repository
            .audio_reference("audio-fixture", segment)
            .is_err());
        assert_eq!(
            repository.list_trash(now).unwrap()[0].started_at_ms,
            before.session.started_at_ms
        );
        assert!(path.exists());
        repository
            .restore_session("audio-fixture", now + 1)
            .unwrap();
        assert_eq!(
            repository.workspace("audio-fixture").unwrap().session,
            before.session
        );
        assert!(repository.audio_reference("audio-fixture", segment).is_ok());
        assert_eq!(
            repository
                .list_sessions(Some("comet"), 0, 10)
                .unwrap()
                .total,
            1
        );
        assert!(repository.list_trash(now + 1).unwrap().is_empty());
        assert!(repository.delete_trashed_session("audio-fixture").is_err());
        assert!(path.exists());
    }

    #[test]
    fn trash_expires_at_thirty_days_and_delete_all_clears_recovery_copies() {
        let (_temp, repository) = repository();
        let first = finish_fixture_with_audio(&repository, "expires");
        let second = finish_fixture_with_audio(&repository, "cleared");
        let now = 100 * DAY_MS;
        repository.trash_session("expires", now).unwrap();
        repository.trash_session("cleared", now + DAY_MS).unwrap();
        repository
            .purge_trash(Some(now + TRASH_LIFETIME_MS - 1))
            .unwrap();
        assert!(first.exists());
        assert!(repository
            .restore_session("expires", now + TRASH_LIFETIME_MS)
            .is_err());
        repository
            .purge_trash(Some(now + TRASH_LIFETIME_MS))
            .unwrap();
        assert!(!first.exists());
        assert!(second.exists());
        assert_eq!(
            repository
                .list_trash(now + TRASH_LIFETIME_MS)
                .unwrap()
                .len(),
            1
        );
        repository.delete_all().unwrap();
        assert!(!second.exists());
        assert!(repository
            .list_trash(now + TRASH_LIFETIME_MS)
            .unwrap()
            .is_empty());
        assert!(
            backup_files_newest_first(&repository.root().join("backups"))
                .unwrap()
                .is_empty()
        );
    }

    #[test]
    fn prune_ignores_active_and_trashed_meetings_and_ages_restores_as_new() {
        let (_temp, repository) = repository();
        for id in ["active", "newer", "older", "aged"] {
            repository
                .create_session(id, "base.en", "en", false, false)
                .unwrap();
            if id != "active" {
                repository
                    .finish_session(id, MeetingSessionStatus::Complete, None)
                    .unwrap();
            }
        }
        let now = 100 * DAY_MS;
        let connection = repository.open_checked().unwrap();
        for (id, age) in [("older", 2), ("newer", 1), ("aged", 40)] {
            connection
                .execute(
                    "UPDATE meeting_sessions SET started_at_ms=? WHERE id=?",
                    params![to_i64(now - age * DAY_MS).unwrap(), id],
                )
                .unwrap();
        }
        assert!(repository.trash_session("active", now).is_err());
        assert_eq!(repository.prune_at(Some(30), 2, now, |_| {}).unwrap(), 1);
        assert_eq!(repository.list_trash(now).unwrap()[0].id, "aged");
        repository.restore_session("aged", now + 1).unwrap();
        assert_eq!(
            repository.prune_at(Some(30), 2, now + 1, |_| {}).unwrap(),
            1
        );
        assert_eq!(repository.list_trash(now + 1).unwrap()[0].id, "older");
        assert_eq!(
            repository.prune_at(Some(30), 2, now + 2, |_| {}).unwrap(),
            0
        );
        let page = repository.list_sessions(None, 0, 10).unwrap();
        assert_eq!(
            page.sessions
                .iter()
                .map(|s| s.id.as_str())
                .collect::<Vec<_>>(),
            vec!["active", "newer", "aged"]
        );
    }

    #[test]
    fn upgrading_a_v6_store_preserves_sessions_and_audio_without_trashing_them() {
        let (_temp, repository) = repository();
        let path = finish_fixture_with_audio(&repository, "v6-audio");
        let root = repository.root().to_path_buf();
        let db = repository.open_checked().unwrap();
        db.execute_batch("DROP INDEX meeting_sessions_trash; ALTER TABLE meeting_sessions DROP COLUMN deleted_at_ms;
            ALTER TABLE meeting_sessions DROP COLUMN restored_at_ms; PRAGMA user_version=6;").unwrap();
        drop(db);
        let (upgraded, _) = MeetingRepository::initialize(root).unwrap();
        assert!(upgraded.list_trash(now_ms()).unwrap().is_empty());
        let detail = upgraded.detail("v6-audio").unwrap();
        assert_eq!(detail.segments[0].text, "synthetic comet");
        assert!(upgraded
            .audio_reference("v6-audio", detail.segments[0].id)
            .is_ok());
        assert!(path.exists());
        assert!(backup_files_newest_first(&upgraded.root().join("backups"))
            .unwrap()
            .iter()
            .any(|p| p
                .file_name()
                .unwrap()
                .to_string_lossy()
                .starts_with("meetings-v6-")));
    }

    #[test]
    fn deleting_empty_session_succeeds_with_symlinked_root_ancestor() {
        use std::os::unix::fs::symlink;

        let temp = TempDir::new().unwrap();
        let actual_parent = temp.path().join("actual-parent");
        let symlinked_parent = temp.path().join("symlinked-parent");
        fs::create_dir(&actual_parent).unwrap();
        symlink(&actual_parent, &symlinked_parent).unwrap();

        let root = symlinked_parent.join("meetings");
        let (repository, _) = MeetingRepository::initialize(root).unwrap();
        assert_eq!(
            repository.root(),
            actual_parent.join("meetings").canonicalize().unwrap()
        );

        repository
            .create_session("empty-session", "base.en", "en", true, false)
            .unwrap();
        repository
            .finish_session("empty-session", MeetingSessionStatus::Complete, None)
            .unwrap();
        repository.delete_session("empty-session").unwrap();

        assert!(repository.get_session("empty-session").is_err());
        assert_eq!(repository.status().unwrap().session_count, 0);
    }

    #[test]
    fn deleting_empty_session_refuses_symlinked_audio_root() {
        use std::os::unix::fs::symlink;

        let (temp, repository) = repository();
        repository
            .create_session("empty-session", "base.en", "en", true, false)
            .unwrap();
        repository
            .finish_session("empty-session", MeetingSessionStatus::Complete, None)
            .unwrap();

        let audio_root = repository.root().join("audio");
        let outside_audio = temp.path().join("outside-audio");
        fs::rename(&audio_root, &outside_audio).unwrap();
        symlink(&outside_audio, &audio_root).unwrap();

        let error = repository.delete_session("empty-session").unwrap_err();
        assert_eq!(
            error,
            "The meeting audio folder could not be removed safely."
        );
        assert!(repository.get_session("empty-session").is_ok());
        assert!(outside_audio.is_dir());
    }

    #[test]
    fn initialization_refuses_symlinked_store_root_and_preserves_outside_data() {
        use std::os::unix::fs::symlink;

        let temp = TempDir::new().unwrap();
        let outside_root = temp.path().join("outside-store");
        let (outside, _) = MeetingRepository::initialize(outside_root.clone()).unwrap();
        outside
            .create_session("root-link", "base.en", "en", true, true)
            .unwrap();
        let audio = outside.root().join("audio/root-link/me-0.wav");
        fs::create_dir_all(audio.parent().unwrap()).unwrap();
        fs::write(&audio, b"synthetic audio").unwrap();
        let segment = outside
            .insert_pending_segment(
                "root-link",
                MeetingSpeaker::Me,
                0,
                0,
                1_000,
                "audio/root-link/me-0.wav",
            )
            .unwrap();
        outside
            .finalize_segment(segment, "synthetic", true)
            .unwrap();
        outside
            .finish_session("root-link", MeetingSessionStatus::Complete, None)
            .unwrap();

        let store_root = temp.path().join("meetings");
        symlink(&outside_root, &store_root).unwrap();

        assert_eq!(
            MeetingRepository::initialize(store_root).unwrap_err(),
            storage_error()
        );
        assert!(outside.get_session("root-link").is_ok());
        assert_eq!(fs::read(audio).unwrap(), b"synthetic audio");
    }

    fn final_segment(
        repository: &MeetingRepository,
        session_id: &str,
        speaker: MeetingSpeaker,
        sequence: u64,
        text: &str,
    ) -> i64 {
        let channel = speaker.as_db();
        let relative = format!("audio/{session_id}/{channel}-{sequence}.wav");
        let audio = repository.root().join(&relative);
        fs::create_dir_all(audio.parent().unwrap()).unwrap();
        fs::write(&audio, b"wav").unwrap();
        let id = repository
            .insert_pending_segment(
                session_id,
                speaker,
                sequence,
                sequence * 1_000,
                sequence * 1_000 + 500,
                &relative,
            )
            .unwrap();
        repository.finalize_segment(id, text, false).unwrap();
        fs::remove_file(audio).unwrap();
        id
    }

    fn v3_backup_fixture(path: &Path) -> MeetingWorkspace {
        let (_source_root, source) = repository();
        source
            .create_session("recovered-meeting", "base.en", "en", true, false)
            .unwrap();
        let segment = final_segment(
            &source,
            "recovered-meeting",
            MeetingSpeaker::Them,
            0,
            "Preserved transcript evidence",
        );
        source
            .finish_session("recovered-meeting", MeetingSessionStatus::Complete, None)
            .unwrap();
        let artifact = crate::meeting_artifact::MeetingArtifactV1 {
            schema: crate::meeting_artifact::MEETING_ARTIFACT_SCHEMA.into(),
            summary: crate::meeting_artifact::SourcedMeetingText {
                text: "Generated summary".into(),
                source_segment_ids: vec![segment],
            },
            decisions: Vec::new(),
            action_items: Vec::new(),
            open_questions: Vec::new(),
        };
        source
            .save_artifact("recovered-meeting", &artifact, 10, 20)
            .unwrap();
        let expected = source
            .save_review(SaveMeetingReviewRequest {
                new_claims: Vec::new(),
                session_id: "recovered-meeting".into(),
                expected_review_revision: None,
                base: ReviewEditBase::LabelsOnly,
                labels: MeetingSpeakerLabels {
                    me: "Owner".into(),
                    them: "Guests".into(),
                },
                document: None,
            })
            .unwrap();
        source
            .open_checked()
            .unwrap()
            .backup(MAIN_DB, path, None)
            .unwrap();
        let connection = Connection::open(path).unwrap();
        connection.execute_batch(
            "PRAGMA foreign_keys=OFF;
             BEGIN IMMEDIATE;
             CREATE TABLE meeting_segments_v3 (
               id INTEGER PRIMARY KEY AUTOINCREMENT,
               session_id TEXT NOT NULL REFERENCES meeting_sessions(id) ON DELETE CASCADE,
               speaker TEXT NOT NULL CHECK(speaker IN ('me','them')),
               sequence INTEGER NOT NULL CHECK(sequence >= 0),
               start_ms INTEGER NOT NULL CHECK(start_ms >= 0),
               end_ms INTEGER NOT NULL CHECK(end_ms >= start_ms),
               status TEXT NOT NULL CHECK(status IN ('pending','final','failed')),
               text TEXT NOT NULL DEFAULT '', audio_relative_path TEXT, error_code TEXT,
               UNIQUE(session_id, speaker, sequence)
             );
             INSERT INTO meeting_segments_v3 SELECT id, session_id, speaker, sequence, start_ms, end_ms,
               status, text, audio_relative_path, error_code FROM meeting_segments;
             DROP TABLE meeting_segments;
             ALTER TABLE meeting_segments_v3 RENAME TO meeting_segments;
             CREATE INDEX meeting_segments_session_time_idx ON meeting_segments(session_id, start_ms, id);
             CREATE INDEX meeting_segments_pending_idx ON meeting_segments(status, id);
             DROP TABLE meeting_remote_speakers;
             DROP TABLE meeting_sessions_fts;
             DROP TABLE meeting_review_fts;
             DROP INDEX meeting_sessions_trash;
             ALTER TABLE meeting_sessions DROP COLUMN deleted_at_ms;
             ALTER TABLE meeting_sessions DROP COLUMN restored_at_ms;
             ALTER TABLE meeting_sessions DROP COLUMN attendees_json;
             ALTER TABLE meeting_sessions DROP COLUMN title_source;
             ALTER TABLE meeting_sessions DROP COLUMN title;
             PRAGMA user_version=3;
             COMMIT;
             PRAGMA foreign_keys=ON;
             PRAGMA journal_mode=DELETE;"
        ).unwrap();
        migrations::quick_check(&connection).unwrap();
        assert_eq!(migrations::schema_version(&connection).unwrap(), 3);
        migrations::validate_supported_schema(&connection).unwrap();
        assert!(migrations::validate_schema(&connection).is_err());
        expected
    }

    #[test]
    fn corrupted_main_recovers_healthy_v3_backup_without_changing_backup_or_evidence() {
        let root = TempDir::new().unwrap();
        fs::create_dir(root.path().join("backups")).unwrap();
        let backup = root.path().join("backups/meetings-v3-fixture.sqlite3");
        let expected = v3_backup_fixture(&backup);
        let original_backup = fs::read(&backup).unwrap();
        let corrupt_main = b"corrupt live meeting database";
        fs::write(root.path().join(DATABASE_NAME), corrupt_main).unwrap();

        let (recovered, outcome) =
            MeetingRepository::initialize(root.path().to_path_buf()).unwrap();

        assert_eq!(outcome, InitializationOutcome::Recovered);
        assert_eq!(
            serde_json::to_value(recovered.workspace("recovered-meeting").unwrap()).unwrap(),
            serde_json::to_value(expected).unwrap()
        );
        assert_eq!(
            recovered.status().unwrap().schema_version,
            MEETING_STORE_SCHEMA_VERSION
        );
        assert_eq!(
            recovered
                .list_sessions(Some("Preserved transcript"), 0, 10)
                .unwrap()
                .total,
            1
        );
        assert_eq!(fs::read(&backup).unwrap(), original_backup);
        let quarantined = directory_files_newest_first(&root.path().join("quarantine")).unwrap();
        assert_eq!(quarantined.len(), 1);
        assert_eq!(fs::read(&quarantined[0]).unwrap(), corrupt_main);
        assert!(!fs::read_dir(root.path())
            .unwrap()
            .flatten()
            .any(|entry| entry
                .file_name()
                .to_string_lossy()
                .starts_with(".meeting-recovery-")));
    }

    #[test]
    fn corrupted_main_recovers_private_metadata_from_a_v5_backup() {
        let root = TempDir::new().unwrap();
        fs::create_dir(root.path().join("backups")).unwrap();
        let backup = root.path().join("backups/meetings-v5-metadata.sqlite3");
        let (_source_root, source) = repository();
        source
            .create_session("metadata-recovery", "base.en", "en", true, false)
            .unwrap();
        source
            .save_metadata(SaveMeetingMetadataRequest {
                session_id: "metadata-recovery".into(),
                title: Some("Private planning title".into()),
                attendees: vec!["Alex".into(), "Casey".into()],
            })
            .unwrap();
        source
            .finish_session("metadata-recovery", MeetingSessionStatus::Complete, None)
            .unwrap();
        let expected = source.workspace("metadata-recovery").unwrap();
        source
            .open_checked()
            .unwrap()
            .backup(MAIN_DB, &backup, None)
            .unwrap();
        fs::write(root.path().join(DATABASE_NAME), b"corrupt database").unwrap();

        let (recovered, outcome) =
            MeetingRepository::initialize(root.path().to_path_buf()).unwrap();

        assert_eq!(outcome, InitializationOutcome::Recovered);
        assert_eq!(
            recovered.workspace("metadata-recovery").unwrap().session,
            expected.session
        );
        assert_eq!(
            recovered
                .list_sessions(Some("planning"), 0, 10)
                .unwrap()
                .total,
            1
        );
    }

    #[test]
    fn corrupted_main_recovers_committed_v3_wal_snapshot() {
        let root = TempDir::new().unwrap();
        fs::create_dir(root.path().join("backups")).unwrap();
        let backup = root.path().join("backups/meetings-v3-wal.sqlite3");
        let mut expected = v3_backup_fixture(&backup);
        let writer = Connection::open(&backup).unwrap();
        writer.pragma_update(None, "journal_mode", "WAL").unwrap();
        writer
            .execute("UPDATE meeting_sessions SET model_name='tiny.en'", [])
            .unwrap();
        expected.session.model_name = "tiny.en".into();
        let original_backup = fs::read(&backup).unwrap();
        assert!(PathBuf::from(format!("{}-wal", backup.display())).exists());
        fs::write(root.path().join(DATABASE_NAME), b"corrupt database").unwrap();

        let (recovered, outcome) =
            MeetingRepository::initialize(root.path().to_path_buf()).unwrap();

        assert_eq!(outcome, InitializationOutcome::Recovered);
        assert_eq!(
            serde_json::to_value(recovered.workspace("recovered-meeting").unwrap()).unwrap(),
            serde_json::to_value(expected).unwrap()
        );
        assert_eq!(migrations::schema_version(&writer).unwrap(), 3);
        assert_eq!(fs::read(&backup).unwrap(), original_backup);
    }

    #[test]
    fn recovery_migrates_supported_v1_and_v2_backups() {
        for version in [1, 2] {
            let root = TempDir::new().unwrap();
            fs::create_dir(root.path().join("backups")).unwrap();
            let backup = root.path().join("backups/meetings-older.sqlite3");
            let mut expected = v3_backup_fixture(&backup);
            let connection = Connection::open(&backup).unwrap();
            connection.execute_batch("DROP TABLE meeting_reviews; ALTER TABLE meeting_artifacts DROP COLUMN revision;").unwrap();
            if version == 1 {
                connection
                    .execute_batch("DROP TABLE meeting_artifacts")
                    .unwrap();
            }
            connection
                .pragma_update(None, "user_version", version)
                .unwrap();
            migrations::validate_supported_schema(&connection).unwrap();
            drop(connection);
            expected.review = None;
            expected.labels = MeetingSpeakerLabels::default();
            if version == 1 {
                expected.generated = None;
            }
            expected.active_document = expected
                .generated
                .as_ref()
                .map(|generated| generated.document.clone());
            expected.active_origin = expected
                .generated
                .as_ref()
                .map(|_| crate::meeting_review::ActiveReviewOrigin::Generated);
            let original = fs::read(&backup).unwrap();
            fs::write(root.path().join(DATABASE_NAME), b"corrupt live database").unwrap();
            let (recovered, outcome) =
                MeetingRepository::initialize(root.path().to_path_buf()).unwrap();
            assert_eq!(outcome, InitializationOutcome::Recovered);
            assert_eq!(
                serde_json::to_value(recovered.workspace("recovered-meeting").unwrap()).unwrap(),
                serde_json::to_value(expected).unwrap()
            );
            assert_eq!(fs::read(&backup).unwrap(), original);
        }
    }

    #[test]
    fn locked_backup_validation_aborts_without_quarantining_the_main() {
        let root = TempDir::new().unwrap();
        fs::create_dir(root.path().join("backups")).unwrap();
        let backup = root.path().join("backups/meetings-v3-locked.sqlite3");
        let expected = v3_backup_fixture(&backup);
        let writer = Connection::open(&backup).unwrap();
        writer.execute_batch("BEGIN EXCLUSIVE").unwrap();
        let original_backup = fs::read(&backup).unwrap();
        let original_main = b"corrupt live database awaiting readable backup";
        fs::write(root.path().join(DATABASE_NAME), original_main).unwrap();

        let result = MeetingRepository::initialize(root.path().to_path_buf());

        assert!(
            result.is_err(),
            "A busy healthy backup must not trigger reinitialization"
        );
        assert_eq!(
            fs::read(root.path().join(DATABASE_NAME)).unwrap(),
            original_main
        );
        assert_eq!(fs::read(&backup).unwrap(), original_backup);
        assert_eq!(
            fs::read_dir(root.path().join("quarantine"))
                .unwrap()
                .count(),
            0
        );
        writer.execute_batch("ROLLBACK").unwrap();
        let (recovered, outcome) =
            MeetingRepository::initialize(root.path().to_path_buf()).unwrap();
        assert_eq!(outcome, InitializationOutcome::Recovered);
        assert_eq!(
            serde_json::to_value(recovered.workspace("recovered-meeting").unwrap()).unwrap(),
            serde_json::to_value(expected).unwrap()
        );
    }

    #[test]
    fn locked_live_database_is_not_misclassified_as_corrupt() {
        let (root, repository) = repository();
        repository
            .create_session("live", "base.en", "en", true, false)
            .unwrap();
        final_segment(
            &repository,
            "live",
            MeetingSpeaker::Me,
            0,
            "New evidence after the startup backup",
        );
        repository
            .finish_session("live", MeetingSessionStatus::Complete, None)
            .unwrap();
        let db_path = repository.db_path.clone();
        drop(repository);
        let writer = Connection::open(&db_path).unwrap();
        writer
            .pragma_update(None, "journal_mode", "DELETE")
            .unwrap();
        writer.execute_batch("BEGIN EXCLUSIVE").unwrap();
        let original = fs::read(&db_path).unwrap();

        let result = MeetingRepository::initialize(root.path().to_path_buf());

        assert!(
            result.is_err(),
            "A busy main database must not be quarantined or restored over"
        );
        assert_eq!(fs::read(&db_path).unwrap(), original);
        assert_eq!(
            fs::read_dir(root.path().join("quarantine"))
                .unwrap()
                .count(),
            0
        );
        writer.execute_batch("ROLLBACK").unwrap();
        let (opened, outcome) = MeetingRepository::initialize(root.path().to_path_buf()).unwrap();
        assert_eq!(outcome, InitializationOutcome::Opened);
        assert_eq!(
            opened.detail("live").unwrap().segments[0].text,
            "New evidence after the startup backup"
        );
    }

    #[test]
    fn schema_inspection_preserves_operational_errors_from_a_locked_disk_backup() {
        let root = TempDir::new().unwrap();
        let backup = root.path().join("v3.sqlite3");
        v3_backup_fixture(&backup);
        let reader =
            Connection::open_with_flags(&backup, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        reader.busy_timeout(std::time::Duration::ZERO).unwrap();
        migrations::quick_check(&reader).unwrap();
        let writer = Connection::open(&backup).unwrap();
        writer.execute_batch("BEGIN EXCLUSIVE").unwrap();
        for result in [
            migrations::quick_check(&reader),
            migrations::validate_supported_schema(&reader),
        ] {
            let error = result.unwrap_err();
            assert!(
                matches!(&error, migrations::MeetingDatabaseError::Sqlite(rusqlite::Error::SqliteFailure(cause, _), _) if matches!(cause.code, rusqlite::ErrorCode::DatabaseBusy | rusqlite::ErrorCode::DatabaseLocked))
            );
            assert!(!error.is_invalid_backup());
            assert!(!error.is_corrupt());
        }
        writer.execute_batch("ROLLBACK").unwrap();
        migrations::quick_check(&reader).unwrap();
        migrations::validate_supported_schema(&reader).unwrap();
    }

    #[test]
    fn initialization_lease_child_process() {
        use std::io::Read;
        let Some(root) = std::env::var_os("MURMUR_TEST_MEETING_INITIALIZE_ROOT").map(PathBuf::from)
        else {
            return;
        };
        let lease = InitializationLease::acquire(&root).unwrap();
        let candidate = RecoveryCandidate::from_backup(&lease, &root.join("backups/v3.sqlite3"))
            .unwrap()
            .unwrap();
        let connection = Connection::open(&candidate.path).unwrap();
        connection
            .pragma_update(None, "journal_mode", "WAL")
            .unwrap();
        connection
            .execute(
                "UPDATE meeting_sessions SET language='candidate-active'",
                [],
            )
            .unwrap();
        // Publish atomically: the parent treats the file's existence as "fully written".
        let pending = root.join("initialize-child-ready.tmp");
        fs::write(
            &pending,
            candidate.path.file_name().unwrap().as_encoded_bytes(),
        )
        .unwrap();
        fs::rename(&pending, root.join("initialize-child-ready")).unwrap();
        let _ = std::io::stdin().read_exact(&mut [0u8]);
        drop(connection);
        drop(candidate);
        drop(lease);
    }

    #[test]
    fn another_process_cannot_sweep_an_active_candidate_and_crash_releases_the_lease() {
        use std::process::{Command, Stdio};
        use std::time::{Duration, Instant};
        let root = TempDir::new().unwrap();
        fs::create_dir(root.path().join("backups")).unwrap();
        let backup = root.path().join("backups/v3.sqlite3");
        let expected = v3_backup_fixture(&backup);
        let original_backup = fs::read(&backup).unwrap();
        let original_main = b"corrupt main awaiting the leased recovery";
        fs::write(root.path().join(DATABASE_NAME), original_main).unwrap();
        let mut child = Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "meeting_store::repository::tests::initialization_lease_child_process",
                "--test-threads=1",
            ])
            .env("MURMUR_TEST_MEETING_INITIALIZE_ROOT", root.path())
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::inherit())
            .spawn()
            .unwrap();
        let input = child.stdin.take().unwrap();
        let ready = root.path().join("initialize-child-ready");
        let deadline = Instant::now() + Duration::from_secs(10);
        while !ready.exists() && Instant::now() < deadline {
            assert!(
                child.try_wait().unwrap().is_none(),
                "Lease holder exited before publishing its candidate"
            );
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(ready.exists(), "Lease holder did not become ready");
        let candidate = root.path().join(fs::read_to_string(&ready).unwrap());
        let protected = ["", "-wal", "-shm"].map(|suffix| {
            let path = PathBuf::from(format!("{}{suffix}", candidate.display()));
            let bytes = fs::read(&path).unwrap();
            (path, bytes)
        });

        let result = MeetingRepository::initialize(root.path().to_path_buf());

        assert!(result.unwrap_err().contains("Another Murmur instance"));
        for (path, bytes) in &protected {
            assert_eq!(fs::read(path).unwrap(), *bytes);
        }
        assert_eq!(
            fs::read(root.path().join(DATABASE_NAME)).unwrap(),
            original_main
        );
        assert_eq!(fs::read(&backup).unwrap(), original_backup);
        assert!(!root.path().join("quarantine").exists());
        child.kill().unwrap();
        child.wait().unwrap();
        drop(input);
        assert!(
            candidate.exists(),
            "Hard termination must leave the disposable candidate for startup cleanup"
        );

        let (recovered, outcome) =
            MeetingRepository::initialize(root.path().to_path_buf()).unwrap();
        assert_eq!(outcome, InitializationOutcome::Recovered);
        for (path, _) in protected {
            assert!(!path.exists());
        }
        assert_eq!(
            serde_json::to_value(recovered.workspace("recovered-meeting").unwrap()).unwrap(),
            serde_json::to_value(expected).unwrap()
        );
        assert_eq!(fs::read(&backup).unwrap(), original_backup);
    }

    #[test]
    fn recovery_does_not_treat_disk_full_as_an_invalid_backup() {
        let root = TempDir::new().unwrap();
        let backup = root.path().join("v3-full.sqlite3");
        v3_backup_fixture(&backup);
        let connection = Connection::open(&backup).unwrap();
        connection.execute_batch("VACUUM").unwrap();
        let pages: u32 = connection
            .pragma_query_value(None, "page_count", |row| row.get(0))
            .unwrap();
        let free: u32 = connection
            .pragma_query_value(None, "freelist_count", |row| row.get(0))
            .unwrap();
        assert_eq!(free, 0);
        connection
            .pragma_update(None, "max_page_count", pages)
            .unwrap();
        let original = fs::read(&backup).unwrap();

        let error = migrations::migrate(&connection).unwrap_err();

        assert!(
            matches!(&error, migrations::MeetingDatabaseError::Sqlite(rusqlite::Error::SqliteFailure(cause, _), _) if cause.code == rusqlite::ErrorCode::DiskFull)
        );
        assert!(!error.is_invalid_backup());
        drop(connection);
        assert_eq!(fs::read(&backup).unwrap(), original);
    }

    #[test]
    fn recovery_rejects_invalid_newer_backups_and_keeps_the_healthy_source() {
        for fault in [
            "future",
            "missing_column",
            "migration_conflict",
            "foreign_key",
            "corrupt",
        ] {
            let root = TempDir::new().unwrap();
            fs::create_dir(root.path().join("backups")).unwrap();
            let good = root.path().join("backups/meetings-v3-good.sqlite3");
            let expected = v3_backup_fixture(&good);
            let bad = root.path().join("backups/meetings-v3-newer.sqlite3");
            fs::copy(&good, &bad).unwrap();
            if fault == "corrupt" {
                fs::write(&bad, b"corrupt backup").unwrap();
            } else {
                let connection = Connection::open(&bad).unwrap();
                let sql = match fault {
                    "future" => "PRAGMA user_version=999",
                    "missing_column" => "ALTER TABLE meeting_reviews DROP COLUMN me_label",
                    "migration_conflict" => {
                        "CREATE TABLE meeting_remote_speakers(unexpected INTEGER)"
                    }
                    "foreign_key" => {
                        "PRAGMA foreign_keys=OFF; UPDATE meeting_segments SET session_id='missing'"
                    }
                    _ => unreachable!(),
                };
                connection.execute_batch(sql).unwrap();
            }
            fs::File::open(&good)
                .unwrap()
                .set_modified(UNIX_EPOCH + std::time::Duration::from_secs(60))
                .unwrap();
            fs::File::open(&bad)
                .unwrap()
                .set_modified(UNIX_EPOCH + std::time::Duration::from_secs(120))
                .unwrap();
            let good_bytes = fs::read(&good).unwrap();
            let bad_bytes = fs::read(&bad).unwrap();
            fs::write(root.path().join(DATABASE_NAME), b"corrupt live database").unwrap();

            let (recovered, outcome) =
                MeetingRepository::initialize(root.path().to_path_buf()).unwrap();

            assert_eq!(outcome, InitializationOutcome::Recovered, "{fault}");
            assert_eq!(
                serde_json::to_value(recovered.workspace("recovered-meeting").unwrap()).unwrap(),
                serde_json::to_value(expected).unwrap(),
                "{fault}"
            );
            assert_eq!(fs::read(&good).unwrap(), good_bytes, "{fault}");
            assert_eq!(fs::read(&bad).unwrap(), bad_bytes, "{fault}");
            assert!(
                !fs::read_dir(root.path())
                    .unwrap()
                    .flatten()
                    .any(|entry| entry
                        .file_name()
                        .to_string_lossy()
                        .starts_with(".meeting-recovery-")),
                "{fault}"
            );
        }
    }

    #[test]
    fn recovery_retries_backup_when_main_is_missing_after_an_interrupted_publish() {
        let root = TempDir::new().unwrap();
        fs::create_dir(root.path().join("backups")).unwrap();
        let backup = root.path().join("backups/meetings-v3-fixture.sqlite3");
        let expected = v3_backup_fixture(&backup);
        let abandoned = root.path().join(format!(
            ".meeting-recovery-{}.sqlite3",
            uuid::Uuid::new_v4()
        ));
        for suffix in ["", "-wal", "-shm"] {
            fs::write(
                format!("{}{suffix}", abandoned.display()),
                b"abandoned staging data",
            )
            .unwrap();
        }
        let unrelated = root.path().join(".meeting-recovery-user.sqlite3");
        fs::write(&unrelated, b"preserve unrelated file").unwrap();
        let (recovered, outcome) =
            MeetingRepository::initialize(root.path().to_path_buf()).unwrap();
        assert_eq!(outcome, InitializationOutcome::Recovered);
        for suffix in ["", "-wal", "-shm"] {
            assert!(!PathBuf::from(format!("{}{suffix}", abandoned.display())).exists());
        }
        assert_eq!(fs::read(unrelated).unwrap(), b"preserve unrelated file");
        assert_eq!(
            serde_json::to_value(recovered.workspace("recovered-meeting").unwrap()).unwrap(),
            serde_json::to_value(expected).unwrap()
        );
    }

    #[test]
    fn quarantine_preserves_main_and_sidecar_evidence() {
        let (root, repository) = repository();
        for (suffix, bytes) in [
            ("", b"main evidence".as_slice()),
            ("-wal", b"wal evidence"),
            ("-shm", b"shm evidence"),
        ] {
            fs::write(format!("{}{suffix}", repository.db_path.display()), bytes).unwrap();
        }
        let lease = InitializationLease::acquire(repository.root()).unwrap();
        repository.quarantine_live_database(&lease).unwrap();
        let files = directory_files_newest_first(&root.path().join("quarantine")).unwrap();
        assert_eq!(files.len(), 3);
        for (suffix, bytes) in [
            (".sqlite3", b"main evidence".as_slice()),
            (".sqlite3-wal", b"wal evidence"),
            (".sqlite3-shm", b"shm evidence"),
        ] {
            let path = files
                .iter()
                .find(|path| path.to_string_lossy().ends_with(suffix))
                .unwrap();
            assert_eq!(fs::read(path).unwrap(), bytes);
        }
        assert!(!repository.db_path.exists());
    }

    #[test]
    fn primary_connection_uses_expected_pragmas() {
        let (_root, repository) = repository();
        let connection = repository.open_checked().unwrap();
        let journal_mode: String = connection
            .pragma_query_value(None, "journal_mode", |row| row.get(0))
            .unwrap();
        let synchronous: i64 = connection
            .pragma_query_value(None, "synchronous", |row| row.get(0))
            .unwrap();
        let foreign_keys: i64 = connection
            .pragma_query_value(None, "foreign_keys", |row| row.get(0))
            .unwrap();
        let secure_delete: i64 = connection
            .pragma_query_value(None, "secure_delete", |row| row.get(0))
            .unwrap();
        let busy_timeout: i64 = connection
            .pragma_query_value(None, "busy_timeout", |row| row.get(0))
            .unwrap();
        assert_eq!(journal_mode, "wal");
        assert_eq!(synchronous, 2);
        assert_eq!(foreign_keys, 1);
        assert_eq!(secure_delete, 1);
        assert_eq!(busy_timeout, 2000);
    }

    #[test]
    fn backup_listing_orders_by_mtime_before_filename() {
        let temp = TempDir::new().unwrap();
        let dir = temp.path().join("backups");
        fs::create_dir_all(&dir).unwrap();
        // Filename-only descending sort would put "z-old" before "a-new".
        // The correct mtime-first order must put the newer file first
        // regardless of its name.
        let older_name_newer_mtime = dir.join("a-new.sqlite3");
        let newer_name_older_mtime = dir.join("z-old.sqlite3");
        fs::write(&newer_name_older_mtime, b"old").unwrap();
        fs::write(&older_name_newer_mtime, b"new").unwrap();

        let old_time = std::time::SystemTime::now() - std::time::Duration::from_secs(3600);
        fs::File::open(&newer_name_older_mtime)
            .unwrap()
            .set_modified(old_time)
            .unwrap();

        let files = backup_files_newest_first(&dir).unwrap();
        assert_eq!(files, vec![older_name_newer_mtime, newer_name_older_mtime]);
    }

    #[test]
    fn backup_retention_counts_standalone_snapshots_not_sidecars() {
        let (root, repository) = repository();
        let connection = repository.open_checked().unwrap();
        for _ in 0..5 {
            repository
                .create_backup(&connection, MEETING_STORE_SCHEMA_VERSION)
                .unwrap();
        }
        let files = directory_files_newest_first(&root.path().join("backups")).unwrap();
        assert_eq!(files.len(), MAX_BACKUPS);
        for path in files {
            assert_eq!(path.extension().unwrap(), "sqlite3");
            let check =
                Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
            migrations::quick_check(&check).unwrap();
            migrations::validate_schema(&check).unwrap();
            let journal: String = check
                .pragma_query_value(None, "journal_mode", |row| row.get(0))
                .unwrap();
            assert_eq!(journal, "delete");
        }
    }

    #[test]
    fn pending_finalize_search_and_delete_are_durable() {
        let (_temp, repository) = repository();
        repository
            .create_session("session-1", "base.en", "en", true, false)
            .unwrap();
        let audio = repository.root().join("audio/session-1/me-0.wav");
        fs::create_dir_all(audio.parent().unwrap()).unwrap();
        fs::write(&audio, b"wav").unwrap();
        let segment = repository
            .insert_pending_segment(
                "session-1",
                MeetingSpeaker::Me,
                0,
                10,
                20,
                "audio/session-1/me-0.wav",
            )
            .unwrap();
        repository
            .finalize_segment(segment, "private sentinel transcript", false)
            .unwrap();
        fs::remove_file(audio).unwrap();
        let page = repository.list_sessions(Some("sentinel"), 0, 20).unwrap();
        assert_eq!(page.total, 1);
        let detail = repository.detail("session-1").unwrap();
        assert_eq!(detail.segments[0].text, "private sentinel transcript");
        assert!(!detail.segments[0].audio_available);
        repository.delete_session("session-1").unwrap();
        assert_eq!(repository.list_sessions(None, 0, 20).unwrap().total, 0);
    }

    #[test]
    fn metadata_save_is_bounded_transactional_and_refreshes_title_search() {
        let (_temp, repository) = repository();
        repository
            .create_session("metadata-session", "base.en", "en", true, false)
            .unwrap();
        let segment = final_segment(
            &repository,
            "metadata-session",
            MeetingSpeaker::Me,
            0,
            "Immutable transcript evidence",
        );
        repository
            .finish_session("metadata-session", MeetingSessionStatus::Complete, None)
            .unwrap();

        let saved = repository
            .save_metadata(SaveMeetingMetadataRequest {
                session_id: "metadata-session".into(),
                title: Some("  Project Atlas  ".into()),
                attendees: vec!["  Alex  ".into(), "Casey".into()],
            })
            .unwrap();
        assert_eq!(saved.session.title.as_deref(), Some("Project Atlas"));
        assert_eq!(saved.session.title_source, Some(MeetingTitleSource::Manual));
        assert_eq!(
            saved.session.attendees,
            vec!["Alex".to_string(), "Casey".to_string()]
        );
        assert_eq!(saved.segments[0].id, segment);
        assert_eq!(saved.segments[0].text, "Immutable transcript evidence");
        assert!(saved.review.is_none());
        assert_eq!(
            repository
                .list_sessions(Some("Atlas"), 0, 10)
                .unwrap()
                .total,
            1
        );

        repository
            .save_metadata(SaveMeetingMetadataRequest {
                session_id: "metadata-session".into(),
                title: Some("Project Borealis".into()),
                attendees: Vec::new(),
            })
            .unwrap();
        assert_eq!(
            repository
                .list_sessions(Some("Atlas"), 0, 10)
                .unwrap()
                .total,
            0
        );
        assert_eq!(
            repository
                .list_sessions(Some("Borealis"), 0, 10)
                .unwrap()
                .total,
            1
        );

        let cleared = repository
            .save_metadata(SaveMeetingMetadataRequest {
                session_id: "metadata-session".into(),
                title: None,
                attendees: Vec::new(),
            })
            .unwrap();
        assert_eq!(cleared.session.title, None);
        assert_eq!(cleared.session.title_source, None);
        assert!(cleared.session.attendees.is_empty());
        assert_eq!(
            repository
                .list_sessions(Some("Borealis"), 0, 10)
                .unwrap()
                .total,
            0
        );
        assert_eq!(
            repository
                .list_sessions(Some("Immutable"), 0, 10)
                .unwrap()
                .total,
            1
        );

        let too_long = "x".repeat(MAX_MEETING_TITLE_CHARS + 1);
        assert!(repository
            .save_metadata(SaveMeetingMetadataRequest {
                session_id: "metadata-session".into(),
                title: Some(too_long),
                attendees: Vec::new(),
            })
            .is_err());
        assert!(repository
            .save_metadata(SaveMeetingMetadataRequest {
                session_id: "metadata-session".into(),
                title: None,
                attendees: vec!["x".repeat(MAX_MEETING_ATTENDEE_CHARS + 1)],
            })
            .is_err());
        assert!(repository
            .save_metadata(SaveMeetingMetadataRequest {
                session_id: "metadata-session".into(),
                title: None,
                attendees: vec!["attendee".into(); MAX_MEETING_ATTENDEES + 1],
            })
            .is_err());
        assert_eq!(
            repository.get_session("metadata-session").unwrap(),
            cleared.session
        );
    }

    #[test]
    fn startup_marks_active_sessions_interrupted_and_keeps_pending_audio() {
        let (temp, repository) = repository();
        repository
            .create_session("session-2", "base.en", "en", true, true)
            .unwrap();
        fs::create_dir_all(repository.root().join("audio/session-2")).unwrap();
        fs::write(repository.root().join("audio/session-2/them-0.wav"), b"wav").unwrap();
        repository
            .insert_pending_segment(
                "session-2",
                MeetingSpeaker::Them,
                0,
                0,
                100,
                "audio/session-2/them-0.wav",
            )
            .unwrap();
        drop(repository);
        let (reopened, _) = MeetingRepository::initialize(temp.path().to_path_buf()).unwrap();
        assert_eq!(
            reopened.get_session("session-2").unwrap().status,
            MeetingSessionStatus::Interrupted
        );
        assert!(reopened.next_pending_segment().unwrap().is_some());
    }

    #[test]
    fn orphan_audio_is_swept_without_deleting_owned_pending_chunks() {
        let (temp, repository) = repository();
        repository
            .create_session("session-3", "base.en", "en", true, true)
            .unwrap();
        fs::create_dir_all(repository.root().join("audio/session-3")).unwrap();
        let owned = repository.root().join("audio/session-3/me-0.wav");
        let orphan = repository.root().join("audio/session-3/orphan.wav");
        fs::write(&owned, b"wav").unwrap();
        fs::write(&orphan, b"wav").unwrap();
        repository
            .insert_pending_segment(
                "session-3",
                MeetingSpeaker::Me,
                0,
                0,
                10,
                "audio/session-3/me-0.wav",
            )
            .unwrap();
        drop(repository);
        let (_reopened, _) = MeetingRepository::initialize(temp.path().to_path_buf()).unwrap();
        assert!(owned.exists());
        assert!(!orphan.exists());
    }

    #[test]
    fn list_is_sql_bounded_and_audio_paths_cannot_escape_the_store() {
        let (_temp, repository) = repository();
        for id in ["session-a", "session-b", "session-c"] {
            repository
                .create_session(id, "base.en", "en", true, false)
                .unwrap();
        }
        let page = repository.list_sessions(None, 1, 2).unwrap();
        assert_eq!(page.total, 3);
        assert_eq!(page.sessions.len(), 2);
        assert!(repository.audio_path("audio/session-a/me-0.wav").is_ok());
        assert!(repository.audio_path("audio/../outside.wav").is_err());
        assert!(repository.audio_path("../outside.wav").is_err());
        assert!(repository
            .insert_pending_segment(
                "session-a",
                MeetingSpeaker::Me,
                0,
                0,
                10,
                "audio/session-a/../../outside.wav",
            )
            .is_err());
    }

    #[test]
    fn session_rows_read_only_their_own_segments() {
        let (_temp, repository) = repository();
        let connection = Connection::open(repository.root().join("meetings.sqlite3")).unwrap();
        // (id, trashed, segments in start order as (status, text)); equal start
        // times across meetings, so ordering falls back to the id.
        type Segments<'a> = &'a [(&'a str, &'a str)];
        let long = vec![("final", "comet long"); 4_800];
        let fixtures: [(&str, bool, Segments); 6] = [
            ("blank", false, &[("final", ""), ("final", "")]),
            ("empty", false, &[]),
            ("long", false, &long),
            (
                "mixed",
                false,
                &[
                    ("pending", ""),
                    ("failed", ""),
                    ("final", ""),
                    ("final", "comet first"),
                    ("final", "comet second"),
                ],
            ),
            ("trashed", true, &[("final", "comet trashed")]),
            ("unfinished", false, &[("pending", ""), ("failed", "")]),
        ];
        connection.execute_batch("BEGIN").unwrap();
        for (id, trashed, segments) in fixtures {
            connection
                .execute(
                    "INSERT INTO meeting_sessions(id, started_at_ms, status, model_name, language, smart_punctuation, retain_audio, deleted_at_ms)
                     VALUES (?, 1, 'complete', 'base.en', 'en', 1, 0, ?)",
                    params![id, trashed.then_some(2)],
                )
                .unwrap();
            for (index, (status, text)) in segments.iter().enumerate() {
                connection
                    .execute(
                        "INSERT INTO meeting_segments(session_id, speaker, sequence, start_ms, end_ms, status, text)
                         VALUES (?1, 'me', ?2, ?2, ?2, ?3, ?4)",
                        params![id, index as i64, status, text],
                    )
                    .unwrap();
                connection
                    .execute(
                        "INSERT INTO meeting_segments_fts(segment_id, session_id, text) VALUES (?, ?, ?)",
                        params![connection.last_insert_rowid(), id, text],
                    )
                    .unwrap();
            }
        }
        connection.execute_batch("COMMIT").unwrap();

        let expected = [
            ("unfinished", 0, ""),
            ("mixed", 3, "comet first"),
            ("long", 4_800, "comet long"),
            ("empty", 0, ""),
            ("blank", 2, ""),
        ]
        .map(|(id, count, preview)| (id.to_string(), count, preview.to_string()));
        let summary =
            |session: MeetingSession| (session.id, session.segment_count, session.preview);
        let list = |query, offset, limit| {
            let page = repository.list_sessions(query, offset, limit).unwrap();
            page.sessions.into_iter().map(summary).collect::<Vec<_>>()
        };
        for analyzed in [false, true] {
            if analyzed {
                connection.execute_batch("ANALYZE").unwrap();
            }
            assert_eq!(list(None, 0, 50), expected);
            assert_eq!(list(None, 1, 2), expected[1..3]);
            assert_eq!(list(Some("comet"), 0, 50), expected[1..3]);
            for row in &expected {
                assert_eq!(&summary(repository.get_session(&row.0).unwrap()), row);
            }
            assert!(repository.get_session("trashed").is_err());

            // A fresh connection plans with the statistics just written.
            let planner = Connection::open(repository.root().join("meetings.sqlite3")).unwrap();
            for filter in ["", " WHERE s.id='mixed'", " WHERE s.id IN ('mixed','long')"] {
                let plan = planner
                    .prepare(&format!("EXPLAIN QUERY PLAN {}{filter}", session_query()))
                    .unwrap()
                    .query_map([], |row| row.get::<_, String>(3))
                    .unwrap()
                    .collect::<Result<Vec<_>, _>>()
                    .unwrap();
                let segment_steps = plan
                    .iter()
                    .filter(|step| step.starts_with("SEARCH g ") || step.starts_with("SCAN g"))
                    .collect::<Vec<_>>();
                assert_eq!(segment_steps.len(), 2, "{plan:?}");
                assert!(
                    segment_steps
                        .iter()
                        .all(|step| step.contains("(session_id=?")),
                    "a meeting row must not read other meetings' segments: {plan:?}"
                );
            }
        }
    }

    #[test]
    fn speaker_echoes_are_marked_on_read_without_touching_stored_evidence() {
        let (_temp, repository) = repository();
        repository
            .create_session("echo", "base.en", "en", true, false)
            .unwrap();
        let remote = final_segment(
            &repository,
            "echo",
            MeetingSpeaker::Them,
            0,
            "Next item is the launch checklist.",
        );
        let echo = final_segment(
            &repository,
            "echo",
            MeetingSpeaker::Me,
            0,
            "next item is the launch check list",
        );
        let genuine = final_segment(
            &repository,
            "echo",
            MeetingSpeaker::Me,
            1,
            "I can take the budget question",
        );
        let later = final_segment(
            &repository,
            "echo",
            MeetingSpeaker::Them,
            200,
            "Next item is the launch checklist.",
        );
        let marks = |segments: &[MeetingSegment]| {
            segments
                .iter()
                .map(|segment| (segment.id, segment.echo_of_segment_id))
                .collect::<std::collections::BTreeMap<_, _>>()
        };
        let detail = repository.detail("echo").unwrap();
        let expected = std::collections::BTreeMap::from([
            (remote, None),
            (echo, Some(remote)),
            (genuine, None),
            (later, None),
        ]);
        assert_eq!(marks(&detail.segments), expected);
        assert_eq!(
            detail
                .segments
                .iter()
                .find(|segment| segment.id == echo)
                .unwrap()
                .text,
            "next item is the launch check list"
        );
        assert_eq!(
            marks(&repository.workspace("echo").unwrap().segments),
            expected
        );

        let context = repository.echo_context("echo", 0, 500).unwrap();
        assert_eq!(
            marks(&context),
            std::collections::BTreeMap::from([
                (remote, None),
                (echo, Some(remote)),
                (genuine, None)
            ])
        );
        let stored: Option<String> = repository
            .open_checked()
            .unwrap()
            .query_row(
                "SELECT text FROM meeting_segments WHERE id=?",
                [echo],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(
            stored.as_deref(),
            Some("next item is the launch check list")
        );
    }

    #[test]
    fn remote_speaker_assignments_are_atomic_bounded_and_session_scoped() {
        let (_temp, repository) = repository();
        for session_id in ["first", "second"] {
            repository
                .create_session(session_id, "base.en", "en", true, false)
                .unwrap();
        }
        let first_remote = final_segment(
            &repository,
            "first",
            MeetingSpeaker::Them,
            0,
            "Remote evidence",
        );
        let first_mic = final_segment(&repository, "first", MeetingSpeaker::Me, 0, "Mic evidence");
        let second_remote = final_segment(
            &repository,
            "second",
            MeetingSpeaker::Them,
            0,
            "Other session evidence",
        );
        assert!(repository
            .apply_remote_speakers("first", &[(first_remote, 1)])
            .is_err());
        for session_id in ["first", "second"] {
            repository
                .finish_session(session_id, MeetingSessionStatus::Complete, None)
                .unwrap();
        }

        assert!(repository
            .apply_remote_speakers("first", &[(first_remote, 1), (first_remote, 2)])
            .is_err());
        assert!(repository
            .apply_remote_speakers("first", &[(first_remote, 1), (first_mic, 2)])
            .is_err());
        let rolled_back = repository.workspace("first").unwrap();
        assert!(rolled_back.remote_speakers.is_empty());
        assert!(rolled_back
            .segments
            .iter()
            .all(|segment| segment.remote_speaker_id.is_none()));

        repository
            .apply_remote_speakers("first", &[(first_remote, 1)])
            .unwrap();
        repository
            .apply_remote_speakers("second", &[(second_remote, 1)])
            .unwrap();
        assert!(repository
            .apply_remote_speakers("first", &[(first_remote, 2)])
            .is_err());
        assert!(repository
            .apply_remote_speakers("second", &[(second_remote, 0)])
            .is_err());

        let renamed = repository
            .rename_remote_speaker("first", 1, "  Casey  ")
            .unwrap();
        assert_eq!(renamed.remote_speakers[0].label, "Casey");
        assert_eq!(renamed.segments[0].text, "Remote evidence");
        assert_eq!(renamed.segments[0].remote_speaker_id, Some(1));
        assert_eq!(renamed.segments[1].text, "Mic evidence");
        assert_eq!(renamed.segments[1].remote_speaker_id, None);
        assert_eq!(
            repository.workspace("second").unwrap().remote_speakers[0].label,
            "Speaker 1"
        );
    }

    #[test]
    fn remote_speaker_foreign_keys_reject_cross_session_and_cascade_on_delete() {
        let (_temp, repository) = repository();
        for session_id in ["owner", "other"] {
            repository
                .create_session(session_id, "base.en", "en", true, false)
                .unwrap();
        }
        let owner_remote = final_segment(
            &repository,
            "owner",
            MeetingSpeaker::Them,
            0,
            "Owner remote",
        );
        let other_remote = final_segment(
            &repository,
            "other",
            MeetingSpeaker::Them,
            0,
            "Other remote",
        );
        for session_id in ["owner", "other"] {
            repository
                .finish_session(session_id, MeetingSessionStatus::Complete, None)
                .unwrap();
        }
        repository
            .apply_remote_speakers("owner", &[(owner_remote, 1)])
            .unwrap();

        let connection = repository.open_checked().unwrap();
        assert!(connection
            .execute(
                "UPDATE meeting_segments SET remote_speaker_id=1 WHERE id=?",
                [other_remote],
            )
            .is_err());
        drop(connection);

        repository.delete_session("owner").unwrap();
        let connection = repository.open_checked().unwrap();
        assert_eq!(
            connection
                .query_row(
                    "SELECT COUNT(*) FROM meeting_remote_speakers WHERE session_id='owner'",
                    [],
                    |row| row.get::<_, i64>(0),
                )
                .unwrap(),
            0
        );
    }

    fn fast_repository() -> (TempDir, MeetingRepository) {
        let (temp, repository) = repository();
        repository.reuse_checked.store(true, Ordering::Relaxed);
        (temp, repository)
    }

    fn rename(
        repository: &MeetingRepository,
        id: &str,
        title: &str,
        attendees: Vec<String>,
    ) -> Result<MeetingWorkspace, String> {
        repository.save_metadata(SaveMeetingMetadataRequest {
            session_id: id.into(),
            title: Some(title.into()),
            attendees,
        })
    }

    fn checks(action: impl FnOnce()) -> usize {
        let before = checked_opens();
        action();
        checked_opens() - before
    }

    /// Overwrite the last pages of the database file behind SQLite's back.
    fn damage_database(repository: &MeetingRepository) {
        use std::io::{Seek, SeekFrom, Write};
        repository
            .with_connection(|connection| {
                connection
                    .execute_batch("PRAGMA wal_checkpoint(TRUNCATE)")
                    .map_err(db_error)
            })
            .unwrap();
        let mut file = fs::OpenOptions::new()
            .write(true)
            .open(&repository.db_path)
            .unwrap();
        file.seek(SeekFrom::End(-3 * 4096)).unwrap();
        file.write_all(&[0xA5; 3 * 4096]).unwrap();
    }

    fn make_recheck_due(repository: &MeetingRepository) {
        repository.lock_connection().as_mut().unwrap().recheck_at = Some(Instant::now());
    }

    #[test]
    fn reusing_the_checked_connection_changes_the_check_count_and_nothing_else() {
        let now = 100 * DAY_MS;
        let run = |reuse: bool| {
            let (_temp, repository) = repository();
            repository.reuse_checked.store(reuse, Ordering::Relaxed);
            for id in ["first", "second"] {
                finish_fixture_with_audio(&repository, id);
            }
            repository
                .with_connection(|connection| {
                    connection
                        .execute_batch(
                            "UPDATE meeting_sessions SET started_at_ms=1000+rowid, ended_at_ms=5000",
                        )
                        .map_err(db_error)
                })
                .unwrap();
            let mut results = Vec::new();
            let counts = [
                checks(|| results.push(format!("{:?}", repository.workspace("first")))),
                checks(|| {
                    results.push(format!(
                        "{:?}",
                        rename(&repository, "first", "Weekly", vec!["Guest".into()])
                    ));
                }),
                checks(|| {
                    results.push(format!("{:?}", repository.trash_session("second", now)));
                }),
                checks(|| results.push(format!("{:?}", repository.list_trash(now)))),
                checks(|| {
                    let mut moved = Vec::new();
                    let count = repository.prune_at(None, 0, now, |id| moved.push(id.to_string()));
                    results.push(format!("{count:?} {moved:?}"));
                }),
                checks(|| {
                    results.push(format!(
                        "{:?}",
                        repository.restore_session("first", now + 1)
                    ));
                }),
            ];
            results.push(format!("{:?}", repository.list_trash(now)));
            results.push(format!("{:?}", repository.workspace("first")));
            results.push(format!(
                "{:?}",
                rename(&repository, "gone", "Title", vec![])
            ));
            results.push(format!("{:?}", repository.trash_session("first", now)));
            (counts, results)
        };
        let (off, expected) = run(false);
        let (on, actual) = run(true);
        assert_eq!(off, [1, 2, 1, 1, 1, 1]);
        assert_eq!(on, [0; 6]);
        assert_eq!(actual, expected);
    }

    #[test]
    fn only_sqlite_errors_make_the_next_call_check_the_database() {
        let (_temp, repository) = fast_repository();
        finish_fixture_with_audio(&repository, "meeting");
        let open_twice = || {
            checks(|| {
                repository.workspace("meeting").unwrap();
                repository.workspace("meeting").unwrap();
            })
        };
        assert!(repository.workspace("gone").is_err());
        assert!(rename(&repository, "gone", "Title", vec![]).is_err());
        assert!(repository.trash_session("gone", now_ms()).is_err());
        assert!(repository.get_session("gone").is_err());
        assert_eq!(open_twice(), 0);

        let broken = |connection: &mut Connection| {
            connection
                .execute_batch("SELECT * FROM missing_table")
                .map_err(db_error)
        };
        assert!(repository.with_checked(broken).is_err());
        assert_eq!(open_twice(), 1);
        assert!(repository.with_connection(broken).is_err());
        assert_eq!(open_twice(), 1);

        // Off keeps today's rule: any error drops the shared connection.
        repository.reuse_checked.store(false, Ordering::Relaxed);
        assert!(repository.get_session("gone").is_err());
        assert_eq!(checks(|| assert!(repository.status().is_ok())), 1);
    }

    #[test]
    fn permanent_deletion_checks_the_database_even_when_reusing_a_connection() {
        let (_temp, repository) = fast_repository();
        for id in ["one", "two", "three"] {
            finish_fixture_with_audio(&repository, id);
        }
        repository.trash_session("one", now_ms()).unwrap();
        repository.trash_session("two", now_ms()).unwrap();
        assert_eq!(
            checks(|| repository.delete_trashed_session("one").unwrap()),
            1
        );
        assert_eq!(checks(|| repository.purge_trash(None).unwrap()), 1);
        assert_eq!(checks(|| repository.delete_all().unwrap()), 1);
    }

    #[test]
    fn damage_while_running_is_found_by_the_recheck_without_stopping_the_live_writer() {
        let (_temp, repository) = fast_repository();
        finish_fixture_with_audio(&repository, "meeting");
        repository
            .create_session("live", "base.en", "en", true, true)
            .unwrap();
        damage_database(&repository);

        // Today's path reports it on the next action.
        repository.reuse_checked.store(false, Ordering::Relaxed);
        assert_eq!(
            repository.workspace("meeting").unwrap_err(),
            storage_error()
        );
        repository.reuse_checked.store(true, Ordering::Relaxed);

        // The shared connection has not noticed, until the recheck is due.
        assert!(repository.list_trash(now_ms()).is_ok());
        make_recheck_due(&repository);
        assert!(repository.list_trash(now_ms()).is_ok());
        let deadline = Instant::now() + Duration::from_secs(30);
        while repository
            .lock_connection()
            .as_ref()
            .unwrap()
            .recheck_at
            .is_some()
        {
            assert!(Instant::now() < deadline, "the recheck must finish");
            std::thread::sleep(Duration::from_millis(5));
        }
        for result in [
            repository.list_trash(now_ms()).map(drop),
            repository.workspace("meeting").map(drop),
            rename(&repository, "meeting", "Title", vec![]).map(drop),
            repository.trash_session("meeting", now_ms()),
            repository.restore_session("meeting", now_ms()),
            repository.prune(None, 1, |_| {}).map(drop),
        ] {
            assert_eq!(result.unwrap_err(), storage_error());
        }
        assert!(
            repository.lock_connection().is_some(),
            "a live meeting keeps the connection it writes with"
        );
    }

    #[test]
    fn a_passing_recheck_keeps_the_shared_connection() {
        let (_temp, repository) = fast_repository();
        finish_fixture_with_audio(&repository, "meeting");
        make_recheck_due(&repository);
        assert_eq!(
            checks(|| {
                repository.workspace("meeting").unwrap();
                repository.workspace("meeting").unwrap();
            }),
            0,
            "the recheck runs on its own thread"
        );
        repository.recheck();
        let next = repository.lock_connection().as_ref().unwrap().recheck_at;
        assert!(next.unwrap() > Instant::now());
    }

    #[test]
    fn a_replaced_database_is_checked_and_used_from_the_next_call() {
        let (_temp, repository) = fast_repository();
        finish_fixture_with_audio(&repository, "old");
        let (_other_temp, other) = self::repository();
        finish_fixture_with_audio(&other, "new");
        other
            .with_connection(|connection| {
                connection
                    .execute_batch("PRAGMA wal_checkpoint(TRUNCATE)")
                    .map_err(db_error)
            })
            .unwrap();
        // As recovery in another process does it: move the live files aside,
        // then publish the replacement at the same path.
        let quarantine = repository.root().join("quarantine/old.sqlite3");
        crate::sqlite_support::quarantine_with_sidecars(&repository.db_path, &quarantine).unwrap();
        fs::copy(&other.db_path, &repository.db_path).unwrap();

        assert_eq!(
            checks(|| {
                rename(&repository, "new", "Renamed", vec![]).unwrap();
            }),
            1
        );
        assert!(repository.workspace("old").is_err());
        let reopened = Connection::open(&repository.db_path).unwrap();
        let title: String = reopened
            .query_row("SELECT title FROM meeting_sessions", [], |row| row.get(0))
            .unwrap();
        assert_eq!(title, "Renamed", "the write reached the replacement");
        migrations::quick_check(&reopened).unwrap();

        // A damaged replacement is refused.
        fs::rename(&repository.db_path, repository.root().join("aside")).unwrap();
        fs::write(&repository.db_path, [0xA5; 8192]).unwrap();
        assert_eq!(repository.workspace("new").unwrap_err(), storage_error());
    }

    #[test]
    fn a_missing_database_is_an_error_and_is_not_recreated_empty() {
        let (_temp, repository) = fast_repository();
        finish_fixture_with_audio(&repository, "meeting");
        fs::rename(&repository.db_path, repository.root().join("aside")).unwrap();
        assert_eq!(
            repository.workspace("meeting").unwrap_err(),
            storage_error()
        );
        repository.recheck();
        assert!(!repository.db_path.exists());
    }

    #[test]
    fn a_full_disk_fails_the_rename_and_keeps_the_saved_title() {
        let (_temp, repository) = fast_repository();
        finish_fixture_with_audio(&repository, "meeting");
        rename(&repository, "meeting", "Before", vec![]).unwrap();
        repository
            .with_connection(|connection| {
                // Clamped to the current size: no page can be added.
                connection
                    .execute_batch("VACUUM; PRAGMA max_page_count=1")
                    .map_err(db_error)
            })
            .unwrap();
        let attendees = || vec!["a".repeat(MAX_MEETING_ATTENDEE_CHARS); MAX_MEETING_ATTENDEES];
        assert_eq!(
            rename(&repository, "meeting", "After", attendees()).unwrap_err(),
            storage_error()
        );
        // The next call checks first, then its connection replaces the failed one.
        let mut session = None;
        assert_eq!(
            checks(|| session = Some(repository.workspace("meeting").unwrap().session)),
            1
        );
        let session = session.unwrap();
        assert_eq!(session.title.as_deref(), Some("Before"));
        assert!(session.attendees.is_empty());
        assert!(
            repository.lock_connection().is_some(),
            "closing it would delete WAL files a full disk cannot recreate"
        );
        rename(&repository, "meeting", "After", attendees()).unwrap();
    }

    #[test]
    fn opens_renames_and_trashing_share_the_connection_with_a_live_meeting() {
        let (_temp, repository) = fast_repository();
        repository
            .create_session("live", "base.en", "en", true, true)
            .unwrap();
        let old = (0..10).map(|n| format!("old-{n}")).collect::<Vec<_>>();
        for id in &old {
            finish_fixture_with_audio(&repository, id);
        }
        std::thread::scope(|scope| {
            scope.spawn(|| {
                for n in 0..60_u64 {
                    let path = format!("audio/live/me-{n:08}.wav");
                    let start = n * 1000;
                    let id = repository
                        .insert_pending_segment(
                            "live",
                            MeetingSpeaker::Me,
                            n,
                            start,
                            start + 900,
                            &path,
                        )
                        .unwrap();
                    repository.finalize_segment(id, "spoken", true).unwrap();
                }
            });
            scope.spawn(|| {
                for n in 0..30 {
                    let title = format!("Title {n}");
                    let saved = rename(&repository, "live", &title, vec![]).unwrap();
                    assert_eq!(saved.session.title, Some(title));
                }
            });
            scope.spawn(|| {
                for id in &old {
                    repository.trash_session(id, now_ms()).unwrap();
                    repository.list_trash(now_ms()).unwrap();
                }
            });
            scope.spawn(|| {
                for _ in 0..30 {
                    repository.workspace("live").unwrap();
                }
            });
        });
        let live = repository.workspace("live").unwrap();
        assert_eq!(live.segments.len(), 60);
        assert_eq!(live.session.title.as_deref(), Some("Title 29"));
        assert_eq!(repository.list_trash(now_ms()).unwrap().len(), 10);
    }

    #[test]
    fn a_meeting_deleted_while_it_is_opened_is_whole_or_gone() {
        let (_temp, repository) = fast_repository();
        let doomed = (0..10).map(|n| format!("doomed-{n}")).collect::<Vec<_>>();
        for id in &doomed {
            finish_fixture_with_audio(&repository, id);
        }
        std::thread::scope(|scope| {
            scope.spawn(|| {
                for id in &doomed {
                    repository.trash_session(id, now_ms()).unwrap();
                    repository.delete_trashed_session(id).unwrap();
                }
            });
            scope.spawn(|| {
                for id in doomed.iter().rev().cycle().take(60) {
                    match repository.workspace(id) {
                        Ok(workspace) => assert_eq!(workspace.segments.len(), 1),
                        Err(error) => {
                            assert_eq!(error, "The meeting transcript no longer exists.");
                        }
                    }
                }
            });
        });
        assert_eq!(repository.status().unwrap().session_count, 0);
        assert!(repository.list_trash(now_ms()).unwrap().is_empty());
    }

    #[test]
    fn prune_callbacks_may_use_the_repository() {
        let (_temp, repository) = fast_repository();
        finish_fixture_with_audio(&repository, "meeting");
        let mut trashed = 0;
        repository
            .prune(None, 0, |_| {
                trashed = repository.list_trash(now_ms()).unwrap().len();
            })
            .unwrap();
        assert_eq!(trashed, 1);
    }
}

#[cfg(test)]
#[path = "search_tests.rs"]
mod search_tests;

#[cfg(test)]
#[path = "launch_backup_tests.rs"]
mod launch_backup_tests;
