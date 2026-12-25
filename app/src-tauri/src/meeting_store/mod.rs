mod migrations;
mod repository;
mod search;
mod types;

#[cfg(test)]
pub(crate) use repository::checked_opens;
pub use repository::{InitializationOutcome, MeetingRepository};
pub use types::*;

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use crate::MutexExt;

#[derive(Clone, Default)]
pub struct MeetingStore {
    inner: Arc<Mutex<MeetingStoreInner>>,
    reuse_checked: Arc<AtomicBool>,
}

#[derive(Default)]
struct MeetingStoreInner {
    repository: Option<MeetingRepository>,
    status: MeetingStoreStatus,
}

impl MeetingStore {
    pub fn initialize(&self, root: PathBuf, skip_unchanged_backup: bool) -> MeetingStoreStatus {
        let mut inner = self.inner.lock_or_recover();
        match MeetingRepository::initialize_with(root, skip_unchanged_backup) {
            Ok((mut repository, outcome)) => {
                repository.reuse_checked = self.reuse_checked.clone();
                let now = crate::sqlite_support::now_ms().try_into().unwrap_or(0);
                if repository.purge_trash(Some(now)).is_err() {
                    tracing::warn!(target: "meeting", "Could not purge expired meeting Trash");
                }
                let mut status = repository.status().unwrap_or_default();
                status.availability = match outcome {
                    InitializationOutcome::Opened => MeetingStoreAvailability::Available,
                    InitializationOutcome::Recovered | InitializationOutcome::Reinitialized => {
                        MeetingStoreAvailability::Recovered
                    }
                };
                inner.repository = Some(repository);
                inner.status = status.clone();
                status
            }
            Err(_) => {
                inner.repository = None;
                inner.status = MeetingStoreStatus::default();
                inner.status.clone()
            }
        }
    }

    /// Reuse one checked connection for opening, renaming, trashing, restoring,
    /// counting Trash and pruning, instead of checking the whole database each time.
    pub fn set_reuse_checked(&self, enabled: bool) {
        self.reuse_checked.store(enabled, Ordering::Relaxed);
    }

    pub fn repository(&self) -> Result<MeetingRepository, String> {
        self.inner
            .lock_or_recover()
            .repository
            .clone()
            .ok_or_else(|| "The local meeting transcript store is unavailable.".to_string())
    }

    pub fn status(&self) -> MeetingStoreStatus {
        let inner = self.inner.lock_or_recover();
        match inner
            .repository
            .as_ref()
            .and_then(|repository| repository.status().ok())
        {
            Some(mut status) => {
                status.availability = inner.status.availability;
                status
            }
            None => inner.status.clone(),
        }
    }

    /// Quit path: skipped rather than waited for if the store is busy.
    pub fn checkpoint_on_exit(&self) {
        if let Ok(inner) = self.inner.try_lock() {
            if let Some(repository) = inner.repository.as_ref() {
                repository.checkpoint_on_exit();
            }
        }
    }

    pub fn shrink_memory(&self) {
        if let Some(repository) = self.inner.lock_or_recover().repository.as_ref() {
            repository.shrink_memory();
        }
    }
}
