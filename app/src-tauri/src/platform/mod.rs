//! macOS platform behavior shared behind a small metrics seam.

#[cfg(target_os = "macos")]
#[path = "macos.rs"]
mod current;

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "linux")]
use linux as current;

#[cfg(target_os = "linux")]
pub(crate) use current::open_no_symlinks;

#[cfg(target_os = "macos")]
pub(crate) fn open_no_symlinks(
    path: impl AsRef<std::path::Path>,
    flags: libc::c_int,
) -> std::io::Result<std::fs::File> {
    use std::os::unix::fs::OpenOptionsExt;

    std::fs::OpenOptions::new()
        .read(true)
        .custom_flags(flags | libc::O_NOFOLLOW_ANY)
        .open(path)
}

pub(crate) fn cpu_percent() -> Option<f32> {
    current::cpu_percent()
}

/// Forget the cumulative host CPU baseline, so the next sample primes a new one
/// and reports unavailable instead of averaging over the gap since the last one.
pub(crate) fn reset_cpu_baseline() {
    current::reset_cpu_baseline();
}

/// Whether the Mac currently draws from an adapter or desktop supply.
/// Unknown power state reports `false`, so callers keep battery behavior.
pub(crate) fn on_external_power() -> bool {
    current::on_external_power()
}

#[cfg(any(target_os = "macos", test))]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct CpuTicks {
    active: u64,
    idle: u64,
}

#[cfg(any(target_os = "macos", test))]
impl CpuTicks {
    pub(super) const fn new(active: u64, idle: u64) -> Self {
        Self { active, idle }
    }
}

#[cfg(any(target_os = "macos", test))]
pub(super) fn cpu_percent_between(previous: CpuTicks, current: CpuTicks) -> f32 {
    let active = current.active.wrapping_sub(previous.active);
    let idle = current.idle.wrapping_sub(previous.idle);
    let total = active + idle;
    if total == 0 {
        0.0
    } else {
        (active as f64 / total as f64 * 100.0) as f32
    }
}

#[cfg(any(target_os = "macos", test))]
pub(super) fn update_cpu_percent(
    previous: &mut Option<CpuTicks>,
    current: Option<CpuTicks>,
) -> Option<f32> {
    let current = current?;
    let percent = previous.map(|sample| cpu_percent_between(sample, current));
    *previous = Some(current);
    percent
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(target_os = "macos")]
    #[test]
    fn power_source_read_survives_repeated_snapshots() {
        // Smoke test only: the live supply may change mid-run.
        for _ in 0..64 {
            let _ = on_external_power();
        }
    }

    #[test]
    fn cpu_percent_uses_delta_between_samples() {
        let previous = CpuTicks::new(1_000, 4_000);
        let current = CpuTicks::new(1_075, 4_025);

        assert_eq!(cpu_percent_between(previous, current), 75.0);
    }

    #[test]
    fn cpu_percent_is_zero_without_elapsed_ticks() {
        let snapshot = CpuTicks::new(1_000, 4_000);

        assert_eq!(cpu_percent_between(snapshot, snapshot), 0.0);
    }

    #[test]
    fn failed_sample_preserves_the_previous_baseline() {
        let baseline = CpuTicks::new(1_000, 4_000);
        let mut previous = Some(baseline);

        assert_eq!(update_cpu_percent(&mut previous, None), None);
        assert_eq!(previous, Some(baseline));
        assert_eq!(
            update_cpu_percent(&mut previous, Some(CpuTicks::new(1_025, 4_075))),
            Some(25.0)
        );
    }

    #[test]
    fn a_reset_baseline_does_not_average_over_the_gap() {
        // 599 idle seconds pass unsampled, then one fully busy second.
        let mut previous = Some(CpuTicks::new(0, 0));
        let after_outage = CpuTicks::new(0, 599 * 100);
        let busy_second = CpuTicks::new(100, 599 * 100);

        // Without a reset the busy second is averaged with the whole outage.
        let mut stale = previous;
        let stale_percent = update_cpu_percent(&mut stale, Some(busy_second)).unwrap();
        assert!(stale_percent < 0.2, "{stale_percent}");

        // Resetting on resumption primes a fresh baseline instead.
        previous = None;
        assert_eq!(update_cpu_percent(&mut previous, Some(after_outage)), None);
        assert_eq!(
            update_cpu_percent(&mut previous, Some(busy_second)),
            Some(100.0)
        );
    }

    #[test]
    fn first_sample_is_unavailable_instead_of_zero() {
        let mut previous = None;
        assert_eq!(
            update_cpu_percent(&mut previous, Some(CpuTicks::new(1_000, 4_000))),
            None
        );
        assert_eq!(
            update_cpu_percent(&mut previous, Some(CpuTicks::new(1_025, 4_075))),
            Some(25.0)
        );
    }
}
