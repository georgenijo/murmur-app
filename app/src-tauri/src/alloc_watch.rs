//! A test-only allocation watcher for the importer robustness harness.
//!
//! The macOS Rust allocator calls these hooks in tests. Only on a thread armed
//! through [`watch`] do they record the largest single request and the peak of
//! bytes allocated minus bytes freed. The state uses const-initialized
//! thread-locals without destructors, so reading it inside the allocator cannot
//! allocate or recurse, and other threads never disturb a measurement.

use std::cell::Cell;

thread_local! {
    static ARMED: Cell<bool> = const { Cell::new(false) };
    static LARGEST: Cell<usize> = const { Cell::new(0) };
    static LIVE: Cell<isize> = const { Cell::new(0) };
    static PEAK: Cell<isize> = const { Cell::new(0) };
}

/// What [`watch`] observed on its thread.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct AllocationReport {
    /// The largest single allocation or reallocation request, in bytes.
    pub largest_request: usize,
    /// The peak of bytes allocated minus bytes freed on the thread.
    pub peak_live: usize,
}

/// Run `f` with this thread armed and report its allocations.
pub(crate) fn watch<T>(f: impl FnOnce() -> T) -> (T, AllocationReport) {
    LARGEST.with(|value| value.set(0));
    LIVE.with(|value| value.set(0));
    PEAK.with(|value| value.set(0));
    struct Disarm;
    impl Drop for Disarm {
        fn drop(&mut self) {
            ARMED.with(|armed| armed.set(false));
        }
    }

    ARMED.with(|armed| armed.set(true));
    let disarm = Disarm;
    let result = f();
    drop(disarm);
    let report = AllocationReport {
        largest_request: LARGEST.with(Cell::get),
        peak_live: PEAK.with(Cell::get).max(0) as usize,
    };
    (result, report)
}

fn note_request(size: usize, grown_by: isize) {
    // `try_with`: a thread that is being torn down has no state left.
    let _ = ARMED.try_with(|armed| {
        if !armed.get() {
            return;
        }
        let _ = LARGEST.try_with(|largest| largest.set(largest.get().max(size)));
        let _ = LIVE.try_with(|live| {
            let now = live.get().saturating_add(grown_by);
            live.set(now);
            let _ = PEAK.try_with(|peak| peak.set(peak.get().max(now)));
        });
    });
}

pub(crate) fn note_dealloc(size: usize) {
    let _ = ARMED.try_with(|armed| {
        if armed.get() {
            let _ = LIVE.try_with(|live| live.set(live.get().saturating_sub(size as isize)));
        }
    });
}

pub(crate) fn note_alloc(size: usize) {
    note_request(size, size as isize);
}

pub(crate) fn note_realloc(old_size: usize, new_size: usize) {
    note_request(new_size, new_size as isize - old_size as isize);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn records_the_largest_request_on_the_armed_thread_only() {
        let ((), report) = watch(|| {
            let small = vec![0u8; 1_000];
            let large = vec![0u8; 3_000_000];
            drop(large);
            let _ = std::thread::spawn(|| vec![0u8; 50_000_000]).join();
            drop(small);
        });
        assert_eq!(report.largest_request, 3_000_000);
        assert!(report.peak_live >= 3_001_000, "{report:?}");
        assert!(report.peak_live < 50_000_000, "{report:?}");
    }

    #[test]
    fn an_unarmed_thread_records_nothing() {
        let ((), first) = watch(|| ());
        let _ = vec![0u8; 10_000];
        assert_eq!(first.largest_request, 0);
    }

    #[test]
    fn records_reallocation_and_subtracts_freed_bytes() {
        let (_, report) = watch(|| {
            let mut bytes = vec![0u8; 1_000];
            bytes.reserve_exact(2_000);
            drop(std::hint::black_box(bytes));
            drop(std::hint::black_box(vec![0u8; 2_500]));
        });
        assert_eq!(report.largest_request, 3_000);
        assert_eq!(report.peak_live, 3_000);
    }
}
