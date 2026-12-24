//! Custom macOS malloc zone allocator for accurate Rust heap tracking.
//!
//! By routing all Rust allocations through a dedicated malloc zone ("RustHeapZone"),
//! we get kernel-level per-zone accounting via `malloc_zone_statistics()`.
//! C/C++ FFI code (whisper.cpp) continues using the default system zone.
//! This avoids the counter-drift problem that `cap` and other `GlobalAlloc` wrappers
//! suffer from when FFI code frees Rust-allocated memory.

use std::alloc::{GlobalAlloc, Layout};
use std::os::raw::{c_char, c_uint, c_void};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Once;

/// Allocations at or above this threshold (2 MiB, e.g. long PCM buffers and
/// decoded audio files) bypass macOS libmalloc's large-entry retention cache
/// via direct `mmap`/`munmap`, returning 100% of physical footprint & RSS to
/// macOS the instant Rust drops the buffer.
const MMAP_THRESHOLD: usize = 2 * 1024 * 1024;
/// Minimum macOS VM page alignment (4 KiB on x86_64, 16 KiB on arm64).
const MMAP_MAX_ALIGN: usize = 4096;

static MMAP_BYTES: AtomicUsize = AtomicUsize::new(0);

#[inline]
fn use_direct_mmap(size: usize, align: usize) -> bool {
    size >= MMAP_THRESHOLD && align <= MMAP_MAX_ALIGN
}

unsafe fn mmap_alloc(size: usize) -> *mut u8 {
    let ptr = unsafe {
        libc::mmap(
            std::ptr::null_mut(),
            size,
            libc::PROT_READ | libc::PROT_WRITE,
            libc::MAP_PRIVATE | libc::MAP_ANON,
            -1,
            0,
        )
    };
    if ptr == libc::MAP_FAILED {
        std::ptr::null_mut()
    } else {
        MMAP_BYTES.fetch_add(size, Ordering::Relaxed);
        ptr as *mut u8
    }
}

unsafe fn mmap_dealloc(ptr: *mut u8, size: usize) {
    if !ptr.is_null() {
        MMAP_BYTES.fetch_sub(size, Ordering::Relaxed);
        unsafe {
            libc::munmap(ptr as *mut c_void, size);
        }
    }
}

/// Relaunch this process in place with macOS's space-efficient malloc.
///
/// Loading a model peaks near 500 MB and leaves the default zone fragmented:
/// ~40 MB dirty for ~16 MB live, for as long as the app runs. The
/// space-efficient mode holds the same data in ~20 MB. libmalloc reads the
/// variable only at process start, and the login LaunchAgent starts the binary
/// directly (no `LSEnvironment`), so the process execs itself once. If the exec
/// fails the app simply continues with the default mode.
pub fn relaunch_with_space_efficient_malloc() {
    use std::os::unix::process::CommandExt;
    const MODE: &str = "MallocSpaceEfficient";
    if std::env::var_os(MODE).is_some() {
        return;
    }
    if let Ok(exe) = std::env::current_exe() {
        let error = std::process::Command::new(exe)
            .args(std::env::args_os().skip(1))
            .env(MODE, "1")
            .exec();
        eprintln!("space-efficient malloc relaunch failed: {error}");
    }
}

// --- macOS malloc zone FFI ---

#[repr(C)]
struct MallocZone {
    _opaque: [u8; 0],
}

#[repr(C)]
#[derive(Debug, Default)]
pub struct MallocStatistics {
    pub blocks_in_use: c_uint,
    pub size_in_use: usize,
    pub max_size_in_use: usize,
    pub size_allocated: usize,
}

unsafe extern "C" {
    fn malloc_create_zone(start_size: usize, flags: c_uint) -> *mut MallocZone;
    fn malloc_set_zone_name(zone: *mut MallocZone, name: *const c_char);
    fn malloc_zone_malloc(zone: *mut MallocZone, size: usize) -> *mut c_void;
    fn malloc_zone_memalign(zone: *mut MallocZone, align: usize, size: usize) -> *mut c_void;
    fn malloc_zone_realloc(zone: *mut MallocZone, ptr: *mut c_void, size: usize) -> *mut c_void;
    fn malloc_zone_free(zone: *mut MallocZone, ptr: *mut c_void);
    fn malloc_zone_statistics(zone: *mut MallocZone, stats: *mut MallocStatistics);
    fn malloc_zone_pressure_relief(zone: *mut MallocZone, goal: usize) -> usize;
}

// --- Zone singleton ---

static mut RUST_ZONE: *mut MallocZone = std::ptr::null_mut();
static INIT: Once = Once::new();

/// Zone name as a static null-terminated byte string.
/// MUST NOT use CString::new() here — it allocates via GlobalAlloc,
/// causing infinite recursion since the zone isn't created yet.
static ZONE_NAME: &[u8] = b"RustHeapZone\0";

fn rust_zone() -> *mut MallocZone {
    unsafe {
        INIT.call_once(|| {
            RUST_ZONE = malloc_create_zone(0, 0);
            malloc_set_zone_name(RUST_ZONE, ZONE_NAME.as_ptr() as *const c_char);
        });
        RUST_ZONE
    }
}

// --- GlobalAlloc implementation ---

pub struct RustZoneAllocator;

unsafe impl GlobalAlloc for RustZoneAllocator {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        #[cfg(test)]
        crate::alloc_watch::note_alloc(layout.size());
        if use_direct_mmap(layout.size(), layout.align()) {
            return unsafe { mmap_alloc(layout.size()) };
        }
        let zone = rust_zone();
        if layout.align() <= 16 {
            // macOS malloc returns 16-byte aligned pointers by default
            unsafe { malloc_zone_malloc(zone, layout.size()) as *mut u8 }
        } else {
            unsafe { malloc_zone_memalign(zone, layout.align(), layout.size()) as *mut u8 }
        }
    }

    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        if use_direct_mmap(layout.size(), layout.align()) {
            #[cfg(test)]
            crate::alloc_watch::note_alloc(layout.size());
            // `MAP_ANON` pages from macOS VM are already zero-filled on demand.
            return unsafe { mmap_alloc(layout.size()) };
        }
        let ptr = unsafe { self.alloc(layout) };
        if !ptr.is_null() {
            unsafe {
                std::ptr::write_bytes(ptr, 0, layout.size());
            }
        }
        ptr
    }

    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        #[cfg(test)]
        crate::alloc_watch::note_dealloc(layout.size());
        if use_direct_mmap(layout.size(), layout.align()) {
            unsafe { mmap_dealloc(ptr, layout.size()) };
            return;
        }
        unsafe { malloc_zone_free(rust_zone(), ptr as *mut c_void) }
    }

    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        #[cfg(test)]
        crate::alloc_watch::note_realloc(layout.size(), new_size);
        let old_mmap = use_direct_mmap(layout.size(), layout.align());
        let new_mmap = use_direct_mmap(new_size, layout.align());
        if old_mmap || new_mmap {
            let new_ptr = if new_mmap {
                unsafe { mmap_alloc(new_size) }
            } else {
                let zone = rust_zone();
                if layout.align() <= 16 {
                    unsafe { malloc_zone_malloc(zone, new_size) as *mut u8 }
                } else {
                    unsafe { malloc_zone_memalign(zone, layout.align(), new_size) as *mut u8 }
                }
            };
            if new_ptr.is_null() {
                return std::ptr::null_mut();
            }
            unsafe {
                std::ptr::copy_nonoverlapping(ptr, new_ptr, layout.size().min(new_size));
                if old_mmap {
                    mmap_dealloc(ptr, layout.size());
                } else {
                    malloc_zone_free(rust_zone(), ptr as *mut c_void);
                }
            }
            return new_ptr;
        }
        let zone = rust_zone();
        if layout.align() <= 16 {
            // Default macOS malloc alignment — zone realloc preserves this.
            return unsafe { malloc_zone_realloc(zone, ptr as *mut c_void, new_size) as *mut u8 };
        }
        // Over-aligned: malloc_zone_realloc may not preserve stricter alignment
        // if the block moves, so allocate aligned + copy + free.
        let new_ptr = unsafe { malloc_zone_memalign(zone, layout.align(), new_size) as *mut u8 };
        if new_ptr.is_null() {
            return std::ptr::null_mut();
        }
        unsafe {
            std::ptr::copy_nonoverlapping(ptr, new_ptr, layout.size().min(new_size));
            malloc_zone_free(zone, ptr as *mut c_void);
        }
        new_ptr
    }
}

// --- Public query API ---

/// Memory breakdown: (rust_heap_bytes, total_heap_bytes).
///
/// - `rust_heap_bytes`: bytes currently allocated in the Rust zone + direct mmap buffers
/// - `total_heap_bytes`: bytes across ALL malloc zones + direct mmap buffers
///
/// C/FFI heap ≈ total - rust.
pub fn memory_breakdown() -> (usize, usize) {
    let mut rust = MallocStatistics::default();
    let mut total = MallocStatistics::default();
    unsafe {
        malloc_zone_statistics(rust_zone(), &mut rust);
        malloc_zone_statistics(std::ptr::null_mut(), &mut total); // NULL = all zones
    }
    let mmap = MMAP_BYTES.load(Ordering::Relaxed);
    (
        rust.size_in_use.saturating_add(mmap),
        total.size_in_use.saturating_add(mmap),
    )
}

/// Rust heap usage in megabytes (from the RustHeapZone).
pub fn rust_heap_mb() -> u64 {
    rust_heap_bytes() / 1_048_576
}

/// C/C++ FFI heap usage in megabytes (total zones minus Rust zone).
pub fn ffi_heap_mb() -> u64 {
    ffi_heap_bytes() / 1_048_576
}

/// Rust heap usage in bytes (from the RustHeapZone).
pub fn rust_heap_bytes() -> u64 {
    let (rust_bytes, _) = memory_breakdown();
    rust_bytes as u64
}

/// C/C++ FFI heap usage in bytes (all malloc zones minus the Rust zone).
pub fn ffi_heap_bytes() -> u64 {
    let (rust_bytes, total_bytes) = memory_breakdown();
    total_bytes.saturating_sub(rust_bytes) as u64
}

/// Ask macOS libmalloc to return freed magazine/large-region pages from all
/// malloc zones (both `RustHeapZone` and C/FFI default zones) back to the OS.
/// Safe off the audio callback thread; call after model unloads or large PCM drops.
pub fn release_unused_memory() {
    unsafe {
        let _ = malloc_zone_pressure_relief(std::ptr::null_mut(), 0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn large_mmap_alloc_realloc_shrink_and_dealloc_preserve_data_and_accounting() {
        let before = MMAP_BYTES.load(Ordering::Relaxed);
        // Grow across the 2 MiB threshold from RustHeapZone -> direct mmap.
        let mut buf: Vec<u8> = vec![0x5A; 1024 * 1024];
        buf.resize(4 * 1024 * 1024, 0xA5);
        assert!(buf[..1024 * 1024].iter().all(|&b| b == 0x5A));
        assert!(buf[1024 * 1024..].iter().all(|&b| b == 0xA5));
        assert!(MMAP_BYTES.load(Ordering::Relaxed) >= before + 4 * 1024 * 1024);

        // Shrink back below the 2 MiB threshold (direct mmap -> RustHeapZone).
        buf.truncate(512 * 1024);
        buf.shrink_to_fit();
        assert!(buf.iter().all(|&b| b == 0x5A));
        assert_eq!(MMAP_BYTES.load(Ordering::Relaxed), before);

        // Zeroed large allocation works and releases cleanly on drop.
        let zeroed: Vec<f32> = vec![0.0_f32; 1024 * 1024]; // 4 MiB
        assert!(zeroed.iter().all(|&x| x == 0.0));
        assert!(MMAP_BYTES.load(Ordering::Relaxed) >= before + 4 * 1024 * 1024);
        drop(zeroed);
        assert_eq!(MMAP_BYTES.load(Ordering::Relaxed), before);
    }
}
