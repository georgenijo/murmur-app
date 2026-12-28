//! Native window transport for the live dictation preview popover (#611).
//!
//! The opt-in preview is a small, non-activating, click-through live-words pill
//! attached below the actual overlay frame while recording. It shows the
//! words recognized so far. It is presentation only. It never owns transcript
//! state or takes focus. The hidden webview renders recognized words first,
//! then asks Rust to show the native window for the exact recording. Rust hides
//! the window when that recording stops being current.
//!
//! When a stop hands the recording to delivery, delivery owns the hide: it is
//! queued on the main thread directly behind the paste job, so a hide never
//! sits ahead of the paste. Every path that ends without a paste hides when
//! its owner drops. Cancels and interruptions while recording are still hidden
//! by the partial ticker.
//!
//! Provisional content never enters the island or the final-delivery path.
//! The existing partial API provides no authoritative stable-word boundary.

use crate::commands::native_window::PopoverSpec;
use crate::state::DictationStatus;
use crate::{MutexExt, State};
use std::sync::atomic::{AtomicU64, Ordering};
use tauri::Manager;

const WIDTH: f64 = 460.0;
const HEIGHT: f64 = 104.0;

// Purely informational while the user is dictating into another app: never
// swallow a click meant for whatever is underneath. A `static`, not a `const`:
// it owns the presentation state that lets hide conceal instead of order out.
static POPOVER: PopoverSpec = PopoverSpec::new("dictation-preview", true);

/// Logical frame for the preview window: horizontally centered on the
/// menu-bar display, tucked directly under the notch (or menu bar on displays
/// without one).
///
/// The anchor is deliberately the primary monitor, matching the overlay's
/// selected display. Both placements follow the actual applied overlay frame:
/// the preview sits below the notch island or above the bottom pill.
fn frame(app: &tauri::AppHandle, notch_h: Option<f64>) -> (f64, f64, f64, f64) {
    let top_inset = top_inset_for(notch_h);
    let monitor = app.primary_monitor().ok().flatten();
    match monitor {
        Some(monitor) => {
            let scale = monitor.scale_factor();
            let width = WIDTH.min(monitor.work_area().size.width as f64 / scale);
            let x = monitor.position().x as f64 / scale
                + (monitor.size().width as f64 / scale - width) / 2.0;
            let base_y = monitor.position().y as f64 / scale + top_inset;
            let (x, y, height) =
                super::overlay::dictation_preview_fit(app, &monitor, width, HEIGHT)
                    .unwrap_or((x, base_y, HEIGHT));
            (x, y, width, height)
        }
        None => (300.0, top_inset, WIDTH, HEIGHT),
    }
}

/// Distance from the top of the monitor to the top of the preview card. An
/// unmeasured, zero, or non-finite notch height means the display measurement
/// has not landed yet — fall back rather than render the card over the menu bar.
fn top_inset_for(notch_h: Option<f64>) -> f64 {
    super::overlay::preview_fallback_inset(notch_h)
}

fn notch_height(app: &tauri::AppHandle) -> Option<f64> {
    app.try_state::<crate::State>()
        .and_then(|state| state.notch_info.lock_or_recover().map(|info| info.height()))
}

/// Show the preview under the notch. Idempotent: repositioning a window that is
/// already visible is how a display change is absorbed.
pub(crate) fn show_internal(app: &tauri::AppHandle) -> Result<(), String> {
    POPOVER.show(app, frame(app, notch_height(app)))?;
    crate::main_thread_watch::section("preview.refit_material", || refit_material(app));
    Ok(())
}

/// A clamped window height moves the card's bottom edge: re-fit its material
/// in the same main-thread turn as the resize.
fn refit_material(app: &tauri::AppHandle) {
    #[cfg(target_os = "macos")]
    super::overlay_material::refit(app, super::overlay_material::LIVE_WORDS_LABEL);
    #[cfg(not(target_os = "macos"))]
    let _ = app;
}

/// The display configuration changed: the popover may no longer be where its
/// last applied frame says, so the next show or follow applies its frame again.
pub(crate) fn invalidate_placement() {
    POPOVER.invalidate_frame();
}

/// Destroy the hidden Live Words preview WebView during idle timeout to reclaim
/// its WebKit Content/GPU process RSS (~35–60 MB). `ensure_window()` lazily
/// rebuilds it on the next Live Words dictation while the first partial decodes.
pub(crate) fn destroy_idle_window(app: &tauri::AppHandle) {
    if POPOVER.is_presented() {
        return;
    }
    let label = super::overlay_material::LIVE_WORDS_LABEL;
    let Some(window) = app.get_webview_window(label) else {
        return;
    };
    let _gate = CREATE_GATE.lock_or_recover();
    if POPOVER.is_presented() {
        return;
    }
    POPOVER.reset_destroyed();
    super::webview_close::close_before_destroy(&window);
    if let Err(error) = window.destroy() {
        tracing::debug!(
            target: "system",
            "idle dictation preview window destroy failed: {}",
            error
        );
    } else {
        tracing::info!(
            target: "system",
            "idle dictation preview window destroyed to reclaim memory"
        );
    }
}

/// Keep an already-visible preview attached to the overlay as its native frame
/// changes. This never shows a hidden window, so recording generation remains
/// owned by `show_dictation_preview`/the Rust ticker. The overlay reports every
/// frame change, most of them no-ops for the preview: an unchanged frame sends
/// nothing to WindowServer and skips the material re-fit.
pub(crate) fn follow_overlay_if_visible(app: &tauri::AppHandle) {
    if !POPOVER.is_presented() {
        return;
    }
    crate::main_thread_watch::section("preview.follow_overlay", || {
        match POPOVER.reposition(app, frame(app, notch_height(app))) {
            Ok(true) => refit_material(app),
            Ok(false) => {}
            Err(error) => {
                tracing::warn!(target: "system", "dictation preview could not follow overlay: {}", error);
                refit_material(app);
            }
        }
    });
}

#[derive(Clone, Copy)]
enum PresentationOutcome {
    Shown,
    ShowFailed,
    Hidden,
    HideFailed,
}

impl PresentationOutcome {
    const fn as_str(self) -> &'static str {
        match self {
            Self::Shown => "shown",
            Self::ShowFailed => "show_failed",
            Self::Hidden => "hidden",
            Self::HideFailed => "hide_failed",
        }
    }
}

/// Why a hide was requested. Logged with each hide so the order relative to
/// the paste is visible per dictation.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum HideTrigger {
    /// Queued directly behind the delivery job (paste or clipboard-only).
    AfterPaste,
    /// Delivery owned the hide but the recording ended without a delivery job:
    /// no speech, empty text, cancel while processing, or an error.
    NoPaste,
    /// The recording stopped being current without a stop handing it to
    /// delivery: cancel or interruption while recording, or a successor.
    RecordingEnded,
}

impl HideTrigger {
    pub(crate) const fn as_str(self) -> &'static str {
        match self {
            Self::AfterPaste => "after_paste",
            Self::NoPaste => "no_paste",
            Self::RecordingEnded => "recording_ended",
        }
    }
}

fn emit_presentation(recording_id: u64, outcome: PresentationOutcome) {
    tracing::info!(
        target: "pipeline",
        event_code = "pipeline.dictation_preview_presentation",
        recording_id,
        outcome = outcome.as_str(),
        "dictation preview presentation changed"
    );
}

fn emit_hide(recording_id: u64, outcome: PresentationOutcome, trigger: HideTrigger) {
    tracing::info!(
        target: "pipeline",
        event_code = "pipeline.dictation_preview_presentation",
        recording_id,
        outcome = outcome.as_str(),
        trigger = trigger.as_str(),
        "dictation preview presentation changed"
    );
}

/// Which recording each side of the hide handoff belongs to.
pub(crate) struct HideOwnership {
    /// Recording whose partial ticker (the only source of a shown preview) runs.
    ticker: AtomicU64,
    /// Recording whose stop handed the hide to delivery.
    delivery: AtomicU64,
}

impl HideOwnership {
    pub(crate) const fn new() -> Self {
        Self {
            ticker: AtomicU64::new(0),
            delivery: AtomicU64::new(0),
        }
    }

    /// Record the ticker's generation. Recording ids only grow, so a stale
    /// generation resuming late is refused atomically instead of replacing
    /// its successor's registration.
    pub(crate) fn ticker_started(&self, recording_id: u64) -> bool {
        recording_id > 0 && self.ticker.fetch_max(recording_id, Ordering::SeqCst) <= recording_id
    }

    /// Called under the dictation lock at the accepted stop transition, before
    /// status leaves `Recording`, so the ticker sees the claim whenever it
    /// sees the stop. Only a recording with a ticker can have a shown preview.
    pub(crate) fn claim_for_delivery(&self, recording_id: u64) -> bool {
        if recording_id == 0 || self.ticker.load(Ordering::SeqCst) != recording_id {
            return false;
        }
        self.delivery.store(recording_id, Ordering::SeqCst);
        true
    }

    /// The recording whose partial ticker last started.
    fn ticker_recording(&self) -> u64 {
        self.ticker.load(Ordering::SeqCst)
    }

    /// Whether the ticker for `recording_id` should hide on exit.
    pub(crate) fn ticker_should_hide(&self, recording_id: u64) -> bool {
        self.delivery.load(Ordering::SeqCst) != recording_id
    }
}

static OWNERSHIP: HideOwnership = HideOwnership::new();

/// Register the ticker for `recording_id`; `false` for an older generation.
/// Called under the dictation lock (see `register_partial_ticker_locked`).
pub(crate) fn note_ticker_started(recording_id: u64) -> bool {
    OWNERSHIP.ticker_started(recording_id)
}

/// Forget every registration, so a golden scenario starts from the same
/// process-global hide ownership whatever ran before it.
#[cfg(test)]
pub(crate) fn reset_ownership_for_test() {
    OWNERSHIP.ticker.store(0, Ordering::SeqCst);
    OWNERSHIP.delivery.store(0, Ordering::SeqCst);
}

/// The partial ticker's exit: hide unless a stop handed the hide to delivery.
pub(crate) fn hide_on_ticker_exit<R: tauri::Runtime>(app: &tauri::AppHandle<R>, recording_id: u64) {
    if OWNERSHIP.ticker_should_hide(recording_id) {
        hide_for_recording(app, recording_id, HideTrigger::RecordingEnded);
    }
}

/// Delivery's ownership of one recording's preview hide. Either
/// [`PreviewHideOwner::after_paste`] queues the hide behind the paste job, or
/// dropping the owner hides at once.
pub(crate) struct PreviewHideOwner {
    hide: Option<Box<dyn FnOnce(HideTrigger) + Send>>,
}

impl PreviewHideOwner {
    fn new(hide: impl FnOnce(HideTrigger) + Send + 'static) -> Self {
        Self {
            hide: Some(Box::new(hide)),
        }
    }

    /// Claim the hide for delivery. Call under the dictation lock at the stop
    /// transition. `None` when this recording never ran a preview ticker.
    pub(crate) fn claim(app: &tauri::AppHandle, recording_id: u64) -> Option<Self> {
        if !OWNERSHIP.claim_for_delivery(recording_id) {
            return None;
        }
        let app = app.clone();
        Some(Self::new(move |trigger| {
            hide_for_recording(&app, recording_id, trigger)
        }))
    }

    /// Queue the hide on the main thread. Call only after the delivery job was
    /// dispatched: main-thread jobs run in dispatch order, so the hide runs
    /// after the paste and the paste never waits for it.
    pub(crate) fn after_paste(mut self) {
        if let Some(hide) = self.hide.take() {
            hide(HideTrigger::AfterPaste);
        }
    }
}

impl Drop for PreviewHideOwner {
    fn drop(&mut self) {
        if let Some(hide) = self.hide.take() {
            hide(HideTrigger::NoPaste);
        }
    }
}

/// Dispatch the delivery job, then queue the preview hide behind it. A failed
/// dispatch means no paste, so the owner's drop hides at once.
pub(crate) fn dispatch_then_hide<T, E>(
    dispatch: impl FnOnce() -> Result<T, E>,
    owner: Option<PreviewHideOwner>,
) -> Result<T, E> {
    let dispatched = dispatch()?;
    if let Some(owner) = owner {
        owner.after_paste();
    }
    Ok(dispatched)
}

/// Show only after the preview webview has committed non-empty text for the
/// exact recording. Rust remains the native visibility and ownership boundary.
fn can_show(app_state: &crate::state::AppState, recording_id: u64) -> bool {
    recording_id > 0
        && app_state.recording_id.load(Ordering::SeqCst) == recording_id
        && app_state.dictation.lock_or_recover().status == DictationStatus::Recording
        && !app_state.is_cancelled(recording_id)
}

fn can_hide(app_state: &crate::state::AppState, recording_id: u64) -> bool {
    app_state.recording_id.load(Ordering::SeqCst) == recording_id
}

#[tauri::command]
pub async fn show_dictation_preview(
    window: tauri::WebviewWindow,
    recording_id: u64,
) -> Result<(), String> {
    if window.label() != "dictation-preview" {
        return Err("dictation preview show is restricted to its own window".to_string());
    }
    let app = window.app_handle().clone();
    if let Some(reason) = declined_for_pill(super::overlay::floating_pill_placed(&app)) {
        // The floating pill shows the words on its own surface; a window left
        // over from the notch placement must stay hidden, so hide it now
        // instead of letting every partial tick find it still presented.
        if POPOVER.is_presented() {
            let hide_app = app.clone();
            let _ = app.run_on_main_thread(crate::main_thread_watch::job(
                "preview.hide_for_pill",
                move || {
                    let _ = POPOVER.hide(&hide_app);
                },
            ));
        }
        return Err(reason.to_string());
    }
    let dispatch_app = app.clone();
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.run_on_main_thread(crate::main_thread_watch::job("preview.show", move || {
        // Validate at presentation time, not before a queued native mutation.
        let state = dispatch_app.state::<State>();
        let result = if can_show(&state.app_state, recording_id) {
            show_internal(&dispatch_app)
        } else {
            Err("dictation preview recording is no longer current".to_string())
        };
        emit_presentation(
            recording_id,
            if result.is_ok() {
                PresentationOutcome::Shown
            } else {
                PresentationOutcome::ShowFailed
            },
        );
        let _ = tx.send(result);
    }))
    .map_err(|_| "dictation preview presentation could not be scheduled".to_string())?;
    rx.await
        .map_err(|_| "dictation preview presentation was cancelled".to_string())?
}

fn hide_for_recording<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    recording_id: u64,
    trigger: HideTrigger,
) {
    let dispatch_app = app.clone();
    let _ = app.run_on_main_thread(crate::main_thread_watch::job("preview.hide", move || {
        // A late hide must not hide its successor, including after this
        // operation spent time queued on the native main thread.
        if !can_hide(&dispatch_app.state::<State>().app_state, recording_id) {
            return;
        }
        crate::main_thread_watch::note_preview_hide(recording_id);
        let result = POPOVER.hide(&dispatch_app);
        emit_hide(
            recording_id,
            if result.is_ok() {
                PresentationOutcome::Hidden
            } else {
                PresentationOutcome::HideFailed
            },
            trigger,
        );
    }));
}

fn apply_initial_size<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    POPOVER.apply_initial_size(app, WIDTH, HEIGHT);
}

/// Whether a settings blob leaves Live Words on. A missing or unreadable value
/// means the default, which is on.
pub(crate) fn live_words_enabled(blob: Option<&str>) -> bool {
    blob.and_then(|blob| serde_json::from_str::<serde_json::Value>(blob).ok())
        .and_then(|value| value.get("overlayLiveWords").and_then(|v| v.as_bool()))
        .unwrap_or(true)
}

/// Why the separate Live Words window must not present: the floating pill
/// carries its own line of words.
fn declined_for_pill(pill_placed: bool) -> Option<&'static str> {
    pill_placed.then_some("the floating pill shows live words itself")
}

/// Whether the separate Live Words window should be built: Live Words is on
/// and the notch island, not the floating pill, is placed.
fn live_words_window_wanted(blob: Option<&str>, pill_placed: bool) -> bool {
    live_words_enabled(blob) && !pill_placed
}

/// Serializes every attempt to build the Live Words window (the ticker's start
/// and a consent commit). Tauri validates a label and registers the window in
/// separate steps, so two builders can both pass validation and create two
/// native windows. Held across the build, which waits for the main thread:
/// only blocking-pool workers take it, never the main thread, the dictation
/// start path, or the settings save path (those only spawn a worker).
static CREATE_GATE: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// Build once under `gate`: the window must still be absent, the recording
/// still current, and Live Words on, all checked after the gate is held. The
/// recording is checked again after the settings read, the slow step. Returns
/// whether `build` ran.
fn create_once(
    gate: &std::sync::Mutex<()>,
    window_exists: impl Fn() -> bool,
    recording_is_current: impl Fn() -> bool,
    live_words_on: impl FnOnce() -> bool,
    build: impl FnOnce(),
) -> bool {
    let _gate = gate.lock_or_recover();
    if window_exists() || !recording_is_current() || !live_words_on() || !recording_is_current() {
        return false;
    }
    build();
    true
}

/// Build the Live Words window the first time a dictation that can show it
/// starts, rather than at launch: someone who has Live Words off, or uses a
/// model without live partials, never pays for its webview. The page loads
/// while the first partial is still being decoded, and partials carry all the
/// words so far, so a tick that lands before it is ready loses nothing. It
/// asks the overlay for its current lift on load. Blocking: it waits for the
/// main thread to build the webview, so run it off the async workers. Builds
/// only for `recording_id` while that recording is current.
pub(crate) fn ensure_window<R: tauri::Runtime>(app: &tauri::AppHandle<R>, recording_id: u64) {
    let label = super::overlay_material::LIVE_WORDS_LABEL;
    create_once(
        &CREATE_GATE,
        || app.get_webview_window(label).is_some(),
        || can_show(&app.state::<State>().app_state, recording_id),
        || {
            let blob = super::settings_store::read_settings_blob(app)
                .ok()
                .flatten();
            // The floating pill carries its own line of words, so it never
            // pays for a second webview.
            live_words_window_wanted(blob.as_deref(), super::overlay::floating_pill_placed(app))
        },
        || build_window(app, label),
    );
}

fn build_window<R: tauri::Runtime>(app: &tauri::AppHandle<R>, label: &str) {
    let Some(config) = app
        .config()
        .app
        .windows
        .iter()
        .find(|window| window.label == label)
        .cloned()
    else {
        return;
    };
    let built = tauri::WebviewWindowBuilder::from_config(app, &config).and_then(|b| b.build());
    match built {
        Ok(window) => {
            super::native_window::draw_overlay_on_cpu(&window);
            apply_initial_size(app);
            tracing::info!(target: "system", "dictation preview window created");
        }
        Err(error) => {
            tracing::warn!(target: "system", %error, "dictation preview window could not be created");
        }
    }
}

/// The recording a missing Live Words window should be built for once Live
/// Words is switched on: the current recording while it is still recording and
/// its partial ticker runs (so the model can show live words). `None` when
/// the window exists or no such recording is active.
fn recording_awaiting_window(
    app_state: &crate::state::AppState,
    ownership: &HideOwnership,
    window_exists: bool,
) -> Option<u64> {
    if window_exists {
        return None;
    }
    let recording_id = ownership.ticker_recording();
    can_show(app_state, recording_id).then_some(recording_id)
}

/// Live Words was committed on. If it was off when the current recording's
/// ticker started, `ensure_window` skipped building the window and will not
/// run again for that recording, so build it now, in the background. The
/// recording is rechecked on the worker, again under the creation gate.
pub(crate) fn ensure_window_after_consent(app: &tauri::AppHandle) {
    let label = super::overlay_material::LIVE_WORDS_LABEL;
    let window_exists = app.get_webview_window(label).is_some();
    let Some(recording_id) =
        recording_awaiting_window(&app.state::<State>().app_state, &OWNERSHIP, window_exists)
    else {
        return;
    };
    let app = app.clone();
    drop(tauri::async_runtime::spawn_blocking(move || {
        if recording_awaiting_window(&app.state::<State>().app_state, &OWNERSHIP, false)
            == Some(recording_id)
        {
            ensure_window(&app, recording_id);
        }
    }));
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, AtomicUsize};

    #[test]
    fn the_floating_pill_declines_the_separate_words_window() {
        // show_dictation_preview refuses while the pill is placed.
        assert!(declined_for_pill(true).is_some());
        assert!(declined_for_pill(false).is_none());
        // ensure_window never builds the window for the pill, even with Live
        // Words on or no setting stored, and still builds it for the notch.
        assert!(!live_words_window_wanted(None, true));
        assert!(!live_words_window_wanted(
            Some(r#"{"overlayLiveWords":true}"#),
            true
        ));
        assert!(live_words_window_wanted(None, false));
        assert!(!live_words_window_wanted(
            Some(r#"{"overlayLiveWords":false}"#),
            false
        ));
    }

    #[test]
    fn a_pill_placement_stops_the_build_through_create_once() {
        let gate = std::sync::Mutex::new(());
        let builds = AtomicUsize::new(0);
        let built = create_once(
            &gate,
            || false,
            || true,
            || live_words_window_wanted(None, true),
            || {
                builds.fetch_add(1, Ordering::SeqCst);
            },
        );
        assert!(!built);
        assert_eq!(builds.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn overlapping_creation_attempts_build_exactly_one_window() {
        // The ticker's start-up worker and a consent-triggered worker both see
        // Live Words on and no window. Only one may build.
        let gate = std::sync::Mutex::new(());
        let exists = AtomicBool::new(false);
        let builds = AtomicUsize::new(0);
        let start = std::sync::Barrier::new(4);
        std::thread::scope(|scope| {
            for _ in 0..4 {
                scope.spawn(|| {
                    start.wait();
                    create_once(
                        &gate,
                        || exists.load(Ordering::SeqCst),
                        || true,
                        || true,
                        || {
                            builds.fetch_add(1, Ordering::SeqCst);
                            // Native creation takes a while; registration
                            // happens only after it.
                            std::thread::sleep(std::time::Duration::from_millis(60));
                            exists.store(true, Ordering::SeqCst);
                        },
                    );
                });
            }
        });
        assert_eq!(builds.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn creation_rechecks_the_recording_after_the_gate_and_after_settings_io() {
        let gate = std::sync::Mutex::new(());
        let built = AtomicBool::new(false);
        let calls = AtomicUsize::new(0);
        // The recording ends while the settings are read: current at first
        // check, gone at the second.
        let made = create_once(
            &gate,
            || false,
            || calls.fetch_add(1, Ordering::SeqCst) == 0,
            || true,
            || built.store(true, Ordering::SeqCst),
        );
        assert!(!made && !built.load(Ordering::SeqCst));
        // Live Words off builds nothing.
        assert!(!create_once(&gate, || false, || true, || false, || {}));
    }

    #[test]
    fn enabling_live_words_mid_recording_asks_for_the_missing_window() {
        // Off at launch, a dictation starts and its ticker registers; the
        // window was not built. Turning Live Words on must ask for it without
        // another recording starting.
        let app_state = crate::state::AppState::default();
        let ownership = HideOwnership::new();
        assert_eq!(
            recording_awaiting_window(&app_state, &ownership, false),
            None
        );

        app_state.recording_id.store(7, Ordering::SeqCst);
        app_state.dictation.lock_or_recover().status = DictationStatus::Recording;
        assert!(ownership.ticker_started(7));
        assert_eq!(
            recording_awaiting_window(&app_state, &ownership, false),
            Some(7)
        );
        // An existing window needs nothing.
        assert_eq!(
            recording_awaiting_window(&app_state, &ownership, true),
            None
        );
    }

    #[test]
    fn a_recording_that_is_over_or_replaced_gets_no_late_window() {
        let app_state = crate::state::AppState::default();
        let ownership = HideOwnership::new();
        app_state.recording_id.store(7, Ordering::SeqCst);
        app_state.dictation.lock_or_recover().status = DictationStatus::Recording;
        assert!(ownership.ticker_started(7));

        // Cancelled.
        app_state.cancelled_id.store(7, Ordering::SeqCst);
        assert_eq!(
            recording_awaiting_window(&app_state, &ownership, false),
            None
        );
        app_state.cancelled_id.store(0, Ordering::SeqCst);

        // Stopped.
        app_state.dictation.lock_or_recover().status = DictationStatus::Processing;
        assert_eq!(
            recording_awaiting_window(&app_state, &ownership, false),
            None
        );
        app_state.dictation.lock_or_recover().status = DictationStatus::Recording;

        // A successor without a ticker (model without live words) is not eligible.
        app_state.recording_id.store(8, Ordering::SeqCst);
        assert_eq!(
            recording_awaiting_window(&app_state, &ownership, false),
            None
        );
    }

    #[test]
    fn live_words_follows_the_saved_setting_and_defaults_on() {
        assert!(live_words_enabled(None));
        assert!(live_words_enabled(Some("not json")));
        assert!(live_words_enabled(Some(r#"{"model":"tiny.en"}"#)));
        assert!(live_words_enabled(Some(r#"{"overlayLiveWords":true}"#)));
        assert!(!live_words_enabled(Some(r#"{"overlayLiveWords":false}"#)));
    }

    fn recording_owner(log: &std::sync::Arc<std::sync::Mutex<Vec<String>>>) -> PreviewHideOwner {
        let log = log.clone();
        PreviewHideOwner::new(move |trigger| log.lock().unwrap().push(trigger.as_str().into()))
    }

    #[test]
    fn delivery_queues_the_hide_behind_the_paste_job() {
        let log = std::sync::Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
        let paste_log = log.clone();
        let result: Result<(), ()> = dispatch_then_hide(
            || {
                paste_log.lock().unwrap().push("paste".into());
                Ok(())
            },
            Some(recording_owner(&log)),
        );
        assert!(result.is_ok());
        assert_eq!(*log.lock().unwrap(), ["paste", "after_paste"]);
    }

    #[test]
    fn a_failed_paste_dispatch_still_hides_once() {
        let log = std::sync::Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
        let result: Result<(), &str> =
            dispatch_then_hide(|| Err("no main thread"), Some(recording_owner(&log)));
        assert!(result.is_err());
        assert_eq!(*log.lock().unwrap(), ["no_paste"]);
    }

    #[test]
    fn every_path_without_a_paste_hides_when_its_owner_drops() {
        // Empty text, no speech, too short, cancel while processing, missing
        // context, stop failure, and pipeline errors all return without
        // reaching delivery; each drops the owner.
        let log = std::sync::Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
        drop(recording_owner(&log));
        assert_eq!(*log.lock().unwrap(), ["no_paste"]);
    }

    #[test]
    fn after_paste_hides_exactly_once() {
        let log = std::sync::Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
        recording_owner(&log).after_paste();
        assert_eq!(*log.lock().unwrap(), ["after_paste"]);
    }

    #[test]
    fn the_ticker_defers_to_delivery_only_for_a_stopped_recording() {
        let ownership = HideOwnership::new();
        // No ticker ran: there is no preview to hide and delivery claims nothing.
        assert!(!ownership.claim_for_delivery(5));
        assert!(ownership.ticker_started(7));
        // Cancelled or interrupted while recording: no stop claim, ticker hides.
        assert!(ownership.ticker_should_hide(7));
        // Accepted stop: delivery claims, the ticker leaves the hide to it.
        assert!(ownership.claim_for_delivery(7));
        assert!(!ownership.ticker_should_hide(7));
        // A successor's ticker never inherits the old claim.
        assert!(ownership.ticker_started(8));
        assert!(ownership.ticker_should_hide(8));
        assert!(!ownership.claim_for_delivery(7));
        assert!(!ownership.claim_for_delivery(0));
    }

    #[test]
    fn a_stale_ticker_registration_cannot_replace_its_successor() {
        let ownership = HideOwnership::new();
        assert!(ownership.ticker_started(8));
        // Generation 7's ready callback resumes after 8 registered.
        assert!(!ownership.ticker_started(7));
        // 8's stop still claims the hide, so its ticker leaves it to delivery.
        assert!(ownership.claim_for_delivery(8));
        assert!(!ownership.ticker_should_hide(8));
        assert!(!ownership.ticker_started(0));
    }

    #[test]
    fn queued_presentation_rechecks_stop_and_restart_ownership() {
        let state = crate::state::AppState::default();
        state.recording_id.store(7, Ordering::SeqCst);
        state.dictation.lock_or_recover().status = DictationStatus::Recording;
        assert!(can_show(&state, 7));
        state.dictation.lock_or_recover().status = DictationStatus::Processing;
        assert!(!can_show(&state, 7));
        assert!(can_hide(&state, 7));
        state.recording_id.store(8, Ordering::SeqCst);
        state.dictation.lock_or_recover().status = DictationStatus::Recording;
        assert!(!can_show(&state, 7));
        assert!(!can_hide(&state, 7));
        assert!(can_show(&state, 8));
        state.cancel_recording(8);
        assert!(!can_show(&state, 8));
    }

    #[test]
    fn preview_sits_below_the_measured_notch() {
        // Without an applied frame, clear the in-menu-bar island plus a 6pt gap.
        assert_eq!(top_inset_for(Some(37.0)), 43.0);
        assert_eq!(top_inset_for(Some(24.0)), 30.0);
    }

    #[test]
    fn unmeasured_or_absurd_notch_heights_fall_back() {
        let fallback = 43.0;
        assert_eq!(top_inset_for(None), fallback);
        assert_eq!(top_inset_for(Some(0.0)), fallback);
        assert_eq!(top_inset_for(Some(-4.0)), fallback);
        assert_eq!(top_inset_for(Some(f64::NAN)), fallback);
        assert_eq!(top_inset_for(Some(f64::INFINITY)), fallback);
    }
}
