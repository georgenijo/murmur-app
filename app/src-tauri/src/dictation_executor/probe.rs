//! Test builds only: what each family entry read at its D entry (the C8.6 evidence the
//! cutover tests check), and where.

use std::sync::atomic::Ordering;

/// What a lifecycle entry's C8.6 assertion read: the persisted M1/M2 and the live
/// `status`/`recording_id`, **as read at the entry**, before the entry re-synced a
/// divergence or ran any effect.
pub(crate) type EntryRead = (
    (
        murmur_dictation_core::status::Status,
        murmur_dictation_core::ids::RecordingId,
    ),
    (
        murmur_dictation_core::status::Status,
        murmur_dictation_core::ids::RecordingId,
    ),
);

static LIFECYCLE_ENTRIES: std::sync::Mutex<Vec<EntryRead>> = std::sync::Mutex::new(Vec::new());
static LIFECYCLE_ENTRIES_ON: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

/// Start or stop remembering each lifecycle entry's read (all threads). Off by default:
/// remembering allocates, which the allocation pins under D must not see.
pub(crate) fn record_lifecycle_entries(on: bool) {
    LIFECYCLE_ENTRIES_ON.store(on, Ordering::Relaxed);
}

pub(crate) fn lifecycle_entry(
    persisted: (
        murmur_dictation_core::status::Status,
        murmur_dictation_core::ids::RecordingId,
    ),
    live: (
        murmur_dictation_core::status::Status,
        murmur_dictation_core::ids::RecordingId,
    ),
) {
    if !LIFECYCLE_ENTRIES_ON.load(Ordering::Relaxed) {
        return;
    }
    LIFECYCLE_ENTRIES
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .push((persisted, live));
}

/// Every lifecycle entry's read since the last call, oldest first.
pub(crate) fn take_lifecycle_entries() -> Vec<EntryRead> {
    std::mem::take(
        &mut *LIFECYCLE_ENTRIES
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()),
    )
}

/// What a stop entry's C8.6 assertion read ([`EntryRead`]) and where the entry is: the
/// `(file, line)` of its `FieldAdapter::stop_view` call.
pub(crate) type StopEntryRead = (EntryRead, (&'static str, u32));

static STOP_ENTRIES: std::sync::Mutex<Vec<StopEntryRead>> = std::sync::Mutex::new(Vec::new());
static STOP_ENTRIES_ON: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// [`record_lifecycle_entries`] for the stop family's entries (`FieldAdapter::stop_view`).
pub(crate) fn record_stop_entries(on: bool) {
    STOP_ENTRIES_ON.store(on, Ordering::Relaxed);
}

/// [`lifecycle_entry`] for the stop family: what a stop entry's C8.6 assertion read, as
/// read at the entry, with the entry's call site.
pub(crate) fn stop_entry(
    persisted: (
        murmur_dictation_core::status::Status,
        murmur_dictation_core::ids::RecordingId,
    ),
    live: (
        murmur_dictation_core::status::Status,
        murmur_dictation_core::ids::RecordingId,
    ),
    caller: &'static std::panic::Location<'static>,
) {
    if !STOP_ENTRIES_ON.load(Ordering::Relaxed) {
        return;
    }
    STOP_ENTRIES
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .push(((persisted, live), (caller.file(), caller.line())));
}

/// Every stop entry's read since the last call, oldest first.
pub(crate) fn take_stop_entries() -> Vec<StopEntryRead> {
    std::mem::take(
        &mut *STOP_ENTRIES
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()),
    )
}

/// What a cancel entry's C8.6 assertion read ([`EntryRead`]) and where the entry is: the
/// `(file, line)` of its `FieldAdapter::cancel_view` call.
pub(crate) type CancelEntryRead = (EntryRead, (&'static str, u32));

static CANCEL_ENTRIES: std::sync::Mutex<Vec<CancelEntryRead>> = std::sync::Mutex::new(Vec::new());
static CANCEL_ENTRIES_ON: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// [`record_lifecycle_entries`] for the cancel family's entry (`FieldAdapter::cancel_view`).
pub(crate) fn record_cancel_entries(on: bool) {
    CANCEL_ENTRIES_ON.store(on, Ordering::Relaxed);
}

/// What a cancel entry's C8.6 assertion read, as read at the entry, with the entry's call
/// site.
pub(crate) fn cancel_entry(
    persisted: (
        murmur_dictation_core::status::Status,
        murmur_dictation_core::ids::RecordingId,
    ),
    live: (
        murmur_dictation_core::status::Status,
        murmur_dictation_core::ids::RecordingId,
    ),
    caller: &'static std::panic::Location<'static>,
) {
    if !CANCEL_ENTRIES_ON.load(Ordering::Relaxed) {
        return;
    }
    CANCEL_ENTRIES
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .push(((persisted, live), (caller.file(), caller.line())));
}

/// Every cancel entry's read since the last call, oldest first.
pub(crate) fn take_cancel_entries() -> Vec<CancelEntryRead> {
    std::mem::take(
        &mut *CANCEL_ENTRIES
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()),
    )
}

/// What a start entry's (or query's) C8.6 read saw, and where: the persisted and the live
/// `(status, recording id)` **as read**, before the entry re-synced a divergence or ran any
/// effect, and the `(file, line)` of the `start_view` / `start_query_view` call. The start
/// cutover owns this type (D-S2c-18 amendment 1): no other cutover's probe types are shared.
pub(crate) type StartEntryRead = (
    (
        (
            murmur_dictation_core::status::Status,
            murmur_dictation_core::ids::RecordingId,
        ),
        (
            murmur_dictation_core::status::Status,
            murmur_dictation_core::ids::RecordingId,
        ),
    ),
    (&'static str, u32),
);

static START_ENTRIES: std::sync::Mutex<Vec<StartEntryRead>> = std::sync::Mutex::new(Vec::new());
static START_ENTRIES_ON: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
static START_QUERIES: std::sync::Mutex<Vec<StartEntryRead>> = std::sync::Mutex::new(Vec::new());
static START_QUERIES_ON: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// [`record_lifecycle_entries`] for the start family's entries (`FieldAdapter::start_view`).
pub(crate) fn record_start_entries(on: bool) {
    START_ENTRIES_ON.store(on, Ordering::Relaxed);
}

/// [`stop_entry`] for the start family: what a start entry's C8.6 assertion read, as read
/// at the entry, with the entry's call site.
pub(crate) fn start_entry(
    persisted: (
        murmur_dictation_core::status::Status,
        murmur_dictation_core::ids::RecordingId,
    ),
    live: (
        murmur_dictation_core::status::Status,
        murmur_dictation_core::ids::RecordingId,
    ),
    caller: &'static std::panic::Location<'static>,
) {
    if !START_ENTRIES_ON.load(Ordering::Relaxed) {
        return;
    }
    START_ENTRIES
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .push(((persisted, live), (caller.file(), caller.line())));
}

/// Every start entry's read since the last call, oldest first.
pub(crate) fn take_start_entries() -> Vec<StartEntryRead> {
    std::mem::take(
        &mut *START_ENTRIES
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()),
    )
}

/// [`record_start_entries`] for the queries 401-404 (`FieldAdapter::start_query_view`).
pub(crate) fn record_start_queries(on: bool) {
    START_QUERIES_ON.store(on, Ordering::Relaxed);
}

/// What a query's persisted read saw (persisted, then live, as read), with its call site.
pub(crate) fn start_query(
    persisted: (
        murmur_dictation_core::status::Status,
        murmur_dictation_core::ids::RecordingId,
    ),
    live: (
        murmur_dictation_core::status::Status,
        murmur_dictation_core::ids::RecordingId,
    ),
    caller: &'static std::panic::Location<'static>,
) {
    if !START_QUERIES_ON.load(Ordering::Relaxed) {
        return;
    }
    START_QUERIES
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .push(((persisted, live), (caller.file(), caller.line())));
}

/// Every query read since the last call, oldest first.
pub(crate) fn take_start_queries() -> Vec<StartEntryRead> {
    std::mem::take(
        &mut *START_QUERIES
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()),
    )
}
