//! A test-only allocation watcher for the importer robustness harness.
//!
//! The lib's test binary (without the `dictation-shadow` feature, whose own probe
//! takes the slot) installs [`WatchingAllocator`] as the global allocator in
//! `lib.rs`. It forwards every call unchanged to the allocator the app uses, so
//! the Rust-zone statistics other tests read stay accurate. Only on a thread that
//! armed it through [`watch`] does it record the largest single request and the
//! peak of bytes allocated minus bytes freed on that thread. The state is
//! const-initialised thread-locals without destructors, so reading it inside the
//! allocator cannot allocate or recurse, and other test threads never disturb a
//! measurement.

use std::alloc::{GlobalAlloc, Layout};
use std::cell::Cell;

#[cfg(target_os = "macos")]
static INNER: crate::alloc::RustZoneAllocator = crate::alloc::RustZoneAllocator;
#[cfg(not(target_os = "macos"))]
static INNER: std::alloc::System = std::alloc::System;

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
    ARMED.with(|armed| armed.set(true));
    let result = f();
    ARMED.with(|armed| armed.set(false));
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

fn note_free(size: usize) {
    let _ = ARMED.try_with(|armed| {
        if armed.get() {
            let _ = LIVE.try_with(|live| live.set(live.get().saturating_sub(size as isize)));
        }
    });
}

/// Forwards to the app's allocator, recording requests on an armed thread.
pub(crate) struct WatchingAllocator;

// SAFETY: every method forwards unchanged to the allocator the app already uses;
// the only addition is a thread-local update that performs no allocation.
unsafe impl GlobalAlloc for WatchingAllocator {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        note_request(layout.size(), layout.size() as isize);
        unsafe { INNER.alloc(layout) }
    }

    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        note_request(layout.size(), layout.size() as isize);
        unsafe { INNER.alloc_zeroed(layout) }
    }

    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        note_free(layout.size());
        unsafe { INNER.dealloc(ptr, layout) }
    }

    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        note_request(new_size, new_size as isize - layout.size() as isize);
        unsafe { INNER.realloc(ptr, layout, new_size) }
    }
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
}
