//! What the kernel charged this process and its children: CPU time, CPU energy
//! and memory. Cohere Transcribe 2 decodes in a child process, so the parent's
//! own counters would make it look free.

use serde::Serialize;

#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessUsage {
    pub cpu_ms: f64,
    /// CPU cores only. Neural Engine and GPU work is not in this number.
    pub cpu_energy_mj: f64,
    pub instructions: u64,
    pub footprint_mb: f64,
    pub peak_footprint_mb: f64,
    pub peak_neural_footprint_mb: f64,
}

impl ProcessUsage {
    fn add(self, other: Self) -> Self {
        Self {
            cpu_ms: self.cpu_ms + other.cpu_ms,
            cpu_energy_mj: self.cpu_energy_mj + other.cpu_energy_mj,
            instructions: self.instructions + other.instructions,
            footprint_mb: self.footprint_mb + other.footprint_mb,
            peak_footprint_mb: self.peak_footprint_mb + other.peak_footprint_mb,
            peak_neural_footprint_mb: self.peak_neural_footprint_mb
                + other.peak_neural_footprint_mb,
        }
    }

    /// Work since `earlier`; the memory fields stay as they are now.
    pub fn since(self, earlier: Self) -> Self {
        Self {
            cpu_ms: (self.cpu_ms - earlier.cpu_ms).max(0.0),
            cpu_energy_mj: (self.cpu_energy_mj - earlier.cpu_energy_mj).max(0.0),
            instructions: self.instructions.saturating_sub(earlier.instructions),
            ..self
        }
    }
}

/// This process plus its direct children. `None` where the kernel cannot say.
pub fn read() -> Option<ProcessUsage> {
    platform::read()
}

#[cfg(target_os = "macos")]
mod platform {
    use super::ProcessUsage;

    const RUSAGE_INFO_V6: libc::c_int = 6;
    const MB: f64 = 1_048_576.0;

    /// `struct rusage_info_v6` from `<sys/resource.h>`; libc stops at v4.
    #[repr(C)]
    #[derive(Clone, Copy)]
    struct RusageInfoV6 {
        uuid: [u8; 16],
        user_time: u64,
        system_time: u64,
        /// `ri_pkg_idle_wkups` to `ri_resident_size`.
        _wakeups_and_sizes: [u64; 5],
        phys_footprint: u64,
        /// `ri_proc_start_abstime` to `ri_logical_writes`.
        _times_and_io: [u64; 20],
        lifetime_max_phys_footprint: u64,
        instructions: u64,
        /// `ri_cycles` to `ri_pcycles`.
        _cycles_and_billing: [u64; 10],
        energy_nj: u64,
        /// `ri_penergy_nj` to `ri_neural_footprint`.
        _performance_cores: [u64; 4],
        lifetime_max_neural_footprint: u64,
        /// `ri_interval_max_neural_footprint` to `ri_reserved`.
        _rest: [u64; 10],
    }

    // 16 bytes of UUID and 56 counters.
    const _: () = assert!(std::mem::size_of::<RusageInfoV6>() == 16 + 56 * 8);

    #[repr(C)]
    struct Timebase {
        numer: u32,
        denom: u32,
    }

    extern "C" {
        fn mach_timebase_info(info: *mut Timebase) -> libc::c_int;
    }

    /// The CPU times are in Mach ticks, which are not nanoseconds on Apple Silicon.
    fn ticks_to_ms(ticks: u64) -> f64 {
        let mut timebase = Timebase { numer: 0, denom: 0 };
        // SAFETY: the pointer is to a live, writable value of the right layout.
        if unsafe { mach_timebase_info(&mut timebase) } != 0 || timebase.denom == 0 {
            return 0.0;
        }
        ticks as f64 * f64::from(timebase.numer) / f64::from(timebase.denom) / 1e6
    }

    pub(super) fn of(pid: libc::pid_t) -> Option<ProcessUsage> {
        let mut info = std::mem::MaybeUninit::<RusageInfoV6>::zeroed();
        // SAFETY: the buffer has the exact size and layout of flavor 6, and an
        // all-zero value is valid for it even if the call fails.
        let info = unsafe {
            if libc::proc_pid_rusage(pid, RUSAGE_INFO_V6, info.as_mut_ptr().cast()) != 0 {
                return None;
            }
            info.assume_init()
        };
        Some(ProcessUsage {
            cpu_ms: ticks_to_ms(info.user_time) + ticks_to_ms(info.system_time),
            cpu_energy_mj: info.energy_nj as f64 / 1e6,
            instructions: info.instructions,
            footprint_mb: info.phys_footprint as f64 / MB,
            peak_footprint_mb: info.lifetime_max_phys_footprint as f64 / MB,
            peak_neural_footprint_mb: info.lifetime_max_neural_footprint as f64 / MB,
        })
    }

    fn children() -> Vec<libc::pid_t> {
        let mut pids = [0 as libc::pid_t; 64];
        // SAFETY: the size passed is the size of the live buffer.
        let count = unsafe {
            libc::proc_listchildpids(
                libc::getpid(),
                pids.as_mut_ptr().cast(),
                std::mem::size_of_val(&pids) as libc::c_int,
            )
        };
        pids[..usize::try_from(count).unwrap_or(0).min(pids.len())].to_vec()
    }

    pub(super) fn read() -> Option<ProcessUsage> {
        // SAFETY: getpid has no preconditions.
        let own = of(unsafe { libc::getpid() })?;
        Some(
            children()
                .into_iter()
                .filter_map(of)
                .fold(own, ProcessUsage::add),
        )
    }
}

#[cfg(not(target_os = "macos"))]
mod platform {
    pub(super) fn read() -> Option<super::ProcessUsage> {
        None
    }
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;
    use std::time::{Duration, Instant};

    #[test]
    fn cpu_work_moves_the_counters_by_about_what_it_took() {
        let before = read().unwrap();
        let started = Instant::now();
        let mut value = 1_u64;
        while started.elapsed() < Duration::from_millis(200) {
            value = std::hint::black_box(value.wrapping_mul(31).wrapping_add(7));
        }
        let used = read().unwrap().since(before);
        // Wrong units (ticks read as nanoseconds) would be off by 41x.
        assert!((20.0..5_000.0).contains(&used.cpu_ms), "{used:?}");
        assert!(used.instructions > 1_000_000, "{used:?}");
        assert!(used.footprint_mb > 1.0 && used.peak_footprint_mb >= used.footprint_mb);
    }

    #[test]
    fn child_processes_are_included() {
        let own = platform::of(std::process::id() as libc::pid_t).unwrap();
        let mut child = std::process::Command::new("/bin/sleep")
            .arg("5")
            .spawn()
            .unwrap();
        let child_usage = platform::of(child.id() as libc::pid_t).unwrap();
        let total = read().unwrap();
        child.kill().unwrap();
        child.wait().unwrap();
        assert!(child_usage.footprint_mb > 0.0);
        assert!(total.peak_footprint_mb >= own.peak_footprint_mb + child_usage.footprint_mb);
    }
}
