//! Launch backups with `skipUnchangedMeetingBackup` on. A "launch" leaks its
//! repository, because the app exits without closing SQLite.
use super::*;
use std::time::{Duration, Instant};
use tempfile::TempDir;

fn launch(root: &Path, skip: bool) -> (MeetingRepository, InitializationOutcome) {
    let (repository, outcome) =
        MeetingRepository::initialize_with(root.to_path_buf(), skip).unwrap();
    std::mem::forget(repository.clone());
    (repository, outcome)
}

fn add_meeting(repository: &MeetingRepository, id: &str) {
    repository
        .create_session(id, "base.en", "en", true, false)
        .unwrap();
    repository
        .finish_session(id, MeetingSessionStatus::Complete, None)
        .unwrap();
}

/// A checkpointed store with three backups holding one, two and three meetings.
fn settled_store() -> TempDir {
    let temp = TempDir::new().unwrap();
    launch(temp.path(), true);
    for id in ["one", "two", "three"] {
        add_meeting(&launch(temp.path(), true).0, id);
    }
    launch(temp.path(), true);
    assert_eq!(backed_up(temp.path()), [3, 2, 1]);
    temp
}

fn backups(root: &Path) -> Vec<PathBuf> {
    backup_files_newest_first(&root.join("backups")).unwrap()
}

/// Meetings in each readable backup, newest first.
fn backed_up(root: &Path) -> Vec<i64> {
    backups(root)
        .iter()
        .filter_map(|path| {
            Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
                .and_then(|db| {
                    db.query_row("SELECT COUNT(*) FROM meeting_sessions", [], |row| {
                        row.get(0)
                    })
                })
                .ok()
        })
        .collect()
}

fn wal_len(root: &Path) -> u64 {
    let wal = crate::sqlite_support::sidecar_path(&root.join(DATABASE_NAME), "-wal");
    fs::metadata(wal).map_or(0, |metadata| metadata.len())
}

fn meetings(repository: &MeetingRepository) -> u64 {
    repository.status().unwrap().session_count
}

#[test]
fn unchanged_launches_keep_three_distinct_backups() {
    let temp = settled_store();
    let before = backups(temp.path());
    for _ in 0..4 {
        launch(temp.path(), true);
    }
    assert_eq!(backups(temp.path()), before);

    // Today's behaviour, unchanged with the setting off: a leftover WAL makes
    // every launch back up again until all three copies are the same.
    add_meeting(&launch(temp.path(), false).0, "four");
    for _ in 0..3 {
        launch(temp.path(), false);
    }
    assert_eq!(backed_up(temp.path()), [4, 4, 4]);
}

#[test]
fn a_real_write_is_backed_up_once_on_the_next_launch() {
    let temp = settled_store();
    add_meeting(&launch(temp.path(), true).0, "four");
    assert!(wal_len(temp.path()) > 0);
    launch(temp.path(), true);
    assert_eq!(wal_len(temp.path()), 0);
    assert_eq!(backed_up(temp.path()), [4, 3, 2]);
    launch(temp.path(), true);
    assert_eq!(backed_up(temp.path()), [4, 3, 2]);
}

#[test]
fn a_blocked_checkpoint_backs_up_without_waiting() {
    let temp = settled_store();
    let (writer, _) = launch(temp.path(), true);
    let reader = Connection::open(temp.path().join(DATABASE_NAME)).unwrap();
    reader
        .execute_batch("BEGIN; SELECT COUNT(*) FROM meeting_sessions;")
        .unwrap();
    add_meeting(&writer, "four");
    let started = Instant::now();
    launch(temp.path(), true);
    assert!(started.elapsed() < Duration::from_millis(1_500));
    assert!(wal_len(temp.path()) > 0);
    assert_eq!(backed_up(temp.path()), [4, 3, 2]);
    // Nothing vouches for that backup, so the next launch makes one more.
    reader.execute_batch("COMMIT").unwrap();
    launch(temp.path(), true);
    assert_eq!(backed_up(temp.path()), [4, 4, 3]);
    launch(temp.path(), true);
    assert_eq!(backed_up(temp.path()), [4, 4, 3]);
}

#[test]
fn a_launch_killed_at_any_step_backs_up_next_time() {
    // After the checkpoint, before the copy.
    let temp = settled_store();
    add_meeting(&launch(temp.path(), true).0, "four");
    let connection = Connection::open(temp.path().join(DATABASE_NAME)).unwrap();
    truncate_wal(&connection);
    assert_eq!(wal_len(temp.path()), 0);
    launch(temp.path(), true);
    assert_eq!(backed_up(temp.path()), [4, 3, 2]);

    // During the copy: a partial file is the newest backup.
    let newest = backups(temp.path()).remove(0);
    let bytes = fs::read(&newest).unwrap();
    let partial = temp.path().join("backups/meetings-v7-partial.sqlite3");
    fs::write(&partial, &bytes[..bytes.len() / 2]).unwrap();
    launch(temp.path(), true);
    assert_eq!(backed_up(temp.path())[0], 4);
    assert_ne!(backups(temp.path())[0], partial);

    // Before or during the fingerprint write.
    let fingerprint = temp.path().join("backups/.backup-fingerprint");
    for torn in [None, Some(0), Some(60)] {
        let newest = backups(temp.path()).remove(0);
        match torn {
            None => fs::remove_file(&fingerprint).unwrap(),
            Some(length) => {
                let bytes = fs::read(&fingerprint).unwrap();
                fs::write(&fingerprint, &bytes[..length]).unwrap();
            }
        }
        launch(temp.path(), true);
        assert_ne!(backups(temp.path())[0], newest, "{torn:?}");
    }
}

#[test]
fn a_damaged_newest_backup_is_replaced() {
    let temp = settled_store();
    let newest = backups(temp.path()).remove(0);
    let length = fs::metadata(&newest).unwrap().len();
    fs::OpenOptions::new()
        .write(true)
        .open(&newest)
        .unwrap()
        .set_len(length / 2)
        .unwrap();
    launch(temp.path(), true);
    assert_ne!(backups(temp.path())[0], newest);
    assert_eq!(backed_up(temp.path())[0], 3);
}

#[test]
fn corruption_is_recovered_at_launch_and_never_backed_up() {
    for (offset, length) in [(0, 100), (4_096, 4_096)] {
        let temp = settled_store();
        let before = backups(temp.path());
        let path = temp.path().join(DATABASE_NAME);
        let mut bytes = fs::read(&path).unwrap();
        bytes[offset..offset + length].fill(0xA5);
        fs::write(&path, &bytes).unwrap();
        let (repository, outcome) = launch(temp.path(), true);
        assert_eq!(outcome, InitializationOutcome::Recovered);
        assert_eq!(meetings(&repository), 3);
        // The restored state is backed up beside the two newest good copies.
        assert_eq!(backed_up(temp.path()), [3, 3, 2]);
        assert_eq!(backups(temp.path())[1..], before[..2]);
        launch(temp.path(), true);
        assert_eq!(backed_up(temp.path()), [3, 3, 2]);
    }
}

#[test]
fn a_missing_database_is_restored_from_backup() {
    let temp = settled_store();
    for suffix in ["", "-wal", "-shm"] {
        let path = crate::sqlite_support::sidecar_path(&temp.path().join(DATABASE_NAME), suffix);
        let _ = fs::remove_file(path);
    }
    let (repository, outcome) = launch(temp.path(), true);
    assert_eq!(outcome, InitializationOutcome::Recovered);
    assert_eq!(meetings(&repository), 3);
}

#[test]
fn a_meeting_active_at_quit_is_interrupted_and_backed_up_once() {
    let temp = settled_store();
    launch(temp.path(), true)
        .0
        .create_session("active", "base.en", "en", true, false)
        .unwrap();
    let (repository, _) = launch(temp.path(), true);
    assert_eq!(
        repository.detail("active").unwrap().session.status,
        MeetingSessionStatus::Interrupted
    );
    launch(temp.path(), true);
    assert_eq!(backed_up(temp.path()), [4, 3, 2]);
}

#[test]
fn an_older_schema_is_backed_up_before_and_after_migration_only_once() {
    let temp = settled_store();
    let database = Connection::open(temp.path().join(DATABASE_NAME)).unwrap();
    database
        .execute_batch(
            "DROP INDEX meeting_sessions_trash;
             ALTER TABLE meeting_sessions DROP COLUMN deleted_at_ms;
             ALTER TABLE meeting_sessions DROP COLUMN restored_at_ms;
             PRAGMA user_version=6;",
        )
        .unwrap();
    std::mem::forget(database);
    let (repository, _) = launch(temp.path(), true);
    assert_eq!(meetings(&repository), 3);
    let after = backups(temp.path());
    let name = |path: &Path| path.file_name().unwrap().to_string_lossy().into_owned();
    assert!(name(&after[0]).starts_with("meetings-v7-"));
    assert!(name(&after[1]).starts_with("meetings-v6-"));
    launch(temp.path(), true);
    assert_eq!(backups(temp.path()), after);
}

#[test]
fn purging_an_unexpired_trash_reuses_the_checked_connection() {
    let temp = settled_store();
    let now = 100 * DAY_MS;
    for (skip, extra_checks) in [(false, 1), (true, 0)] {
        let (repository, _) = launch(temp.path(), skip);
        let before = checked_opens();
        repository.purge_trash(Some(now)).unwrap();
        assert_eq!(checked_opens() - before, extra_checks);
    }
    let (repository, _) = launch(temp.path(), true);
    repository.trash_session("one", now).unwrap();
    repository
        .purge_trash(Some(now + TRASH_LIFETIME_MS - 1))
        .unwrap();
    assert_eq!(repository.list_trash(now).unwrap().len(), 1);
    repository
        .purge_trash(Some(now + TRASH_LIFETIME_MS))
        .unwrap();
    assert!(repository.list_trash(now).unwrap().is_empty());
    assert!(backups(temp.path()).is_empty());
}

#[test]
fn exit_checkpoint_empties_the_wal_unless_off_or_busy() {
    let temp = settled_store();
    let (repository, _) = launch(temp.path(), false);
    add_meeting(&repository, "four");
    repository.checkpoint_on_exit();
    assert!(wal_len(temp.path()) > 0);

    let (repository, _) = launch(temp.path(), true);
    add_meeting(&repository, "five");
    let busy = repository.conn.lock().unwrap();
    repository.checkpoint_on_exit();
    assert!(wal_len(temp.path()) > 0);
    drop(busy);
    repository.checkpoint_on_exit();
    assert_eq!(wal_len(temp.path()), 0);
    // The write still reaches a backup.
    launch(temp.path(), true);
    assert_eq!(backed_up(temp.path())[0], 5);
    // The connection keeps its normal wait for later writers.
    let timeout: i64 = repository
        .with_connection(|connection| {
            connection
                .pragma_query_value(None, "busy_timeout", |row| row.get(0))
                .map_err(db_error)
        })
        .unwrap();
    assert_eq!(timeout, 2_000);
}
