//! Lid (clamshell) state for the lid-closed dictation key.
//!
//! The frontend reads the state once with `get_lid_state` and then follows
//! `lid-state-changed`. Closing or opening a MacBook's lid always
//! reconfigures its displays, so the display-change notification drives the
//! re-reads; `AppleClamshellState` can settle a moment after that
//! notification, so each one schedules a few follow-up reads.

use crate::MutexExt;
use murmur_capture_helper_protocol::ProductionLidState;
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::Emitter;

/// When to re-read the lid after the latest display change.
const SETTLE_READS: [Duration; 4] = [
    Duration::ZERO,
    Duration::from_millis(300),
    Duration::from_secs(1),
    Duration::from_secs(3),
];

fn wire(state: ProductionLidState) -> &'static str {
    match state {
        ProductionLidState::Open => "open",
        ProductionLidState::Closed => "closed",
        ProductionLidState::Unknown => "unknown",
    }
}

/// The lid as the webview names it: `open`, `closed` or `unknown` (no lid,
/// or the power-management registry could not be read).
pub(crate) fn current() -> &'static str {
    wire(crate::microphone_auto::current_lid_state())
}

/// Reports a lid value only when it differs from the last one observed, so
/// settle reads after a notification emit at most one change.
#[derive(Debug, Default)]
struct LidChangeDetector {
    last: Option<&'static str>,
}

impl LidChangeDetector {
    fn observe(&mut self, state: &'static str) -> Option<&'static str> {
        if self.last == Some(state) {
            return None;
        }
        self.last = Some(state);
        Some(state)
    }
}

static DETECTOR: Mutex<LidChangeDetector> = Mutex::new(LidChangeDetector { last: None });
static NOTIFY: OnceLock<Mutex<mpsc::Sender<()>>> = OnceLock::new();

/// The current lid state; the webview's starting point for change events.
#[tauri::command]
pub fn get_lid_state() -> &'static str {
    let state = current();
    DETECTOR.lock_or_recover().observe(state);
    state
}

/// Re-read the lid after a display configuration change and emit
/// `lid-state-changed` if it moved. Cheap on the calling (main) thread: the
/// registry reads run on one worker that coalesces bursts of notifications.
pub(crate) fn display_changed(app: &tauri::AppHandle) {
    let sender = NOTIFY.get_or_init(|| {
        let (tx, rx) = mpsc::channel();
        let app = app.clone();
        if let Err(error) = std::thread::Builder::new()
            .name("lid-watch".into())
            .spawn(move || settle_worker(&app, &rx))
        {
            tracing::warn!(target: "keyboard", "lid watch worker failed to start: {error}");
        }
        Mutex::new(tx)
    });
    let _ = sender.lock_or_recover().send(());
}

fn settle_worker(app: &tauri::AppHandle, rx: &mpsc::Receiver<()>) {
    while rx.recv().is_ok() {
        'notification: loop {
            let started = Instant::now();
            for offset in SETTLE_READS {
                let wait = (started + offset).saturating_duration_since(Instant::now());
                match rx.recv_timeout(wait) {
                    // A newer change restarts the settle schedule.
                    Ok(()) => continue 'notification,
                    Err(RecvTimeoutError::Timeout) => observe_and_emit(app),
                    Err(RecvTimeoutError::Disconnected) => return,
                }
            }
            break;
        }
    }
}

fn observe_and_emit(app: &tauri::AppHandle) {
    let state = current();
    let changed = DETECTOR.lock_or_recover().observe(state);
    if let Some(state) = changed {
        let _ = app.emit("lid-state-changed", state);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wire_names_match_the_frontend() {
        assert_eq!(wire(ProductionLidState::Open), "open");
        assert_eq!(wire(ProductionLidState::Closed), "closed");
        assert_eq!(wire(ProductionLidState::Unknown), "unknown");
    }

    #[test]
    fn only_a_different_value_is_a_change() {
        let mut detector = LidChangeDetector::default();
        assert_eq!(detector.observe("open"), Some("open"));
        assert_eq!(detector.observe("open"), None);
        assert_eq!(detector.observe("closed"), Some("closed"));
        assert_eq!(detector.observe("closed"), None);
        assert_eq!(detector.observe("closed"), None);
        assert_eq!(detector.observe("unknown"), Some("unknown"));
        assert_eq!(detector.observe("open"), Some("open"));
    }

    #[test]
    fn settle_reads_start_at_once_and_end_within_seconds() {
        assert_eq!(SETTLE_READS[0], Duration::ZERO);
        assert!(SETTLE_READS.windows(2).all(|pair| pair[0] < pair[1]));
        assert!(SETTLE_READS[SETTLE_READS.len() - 1] <= Duration::from_secs(5));
    }
}
