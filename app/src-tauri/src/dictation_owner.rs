//! Which page runs the dictation hooks, and how that changes hands.
//!
//! The `main` page normally owns dictation: hotkeys, Stop on Silence, sound
//! cues, history and statistics are React hooks there. A closed `main` window
//! costs its whole WebContent process, so once it is closed and has nothing
//! left to do, the overlay page takes the same hooks over and `main` is
//! destroyed. Reopening the window hands them back.
//!
//! Exactly one page owns dictation. The old owner finishes its disk writes and
//! unmounts before the new one loads history, so the two never write the same
//! file from different snapshots. Hotkey signals that arrive while no page is
//! listening are held here and delivered, in order, to the new owner.

use std::sync::Mutex;
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;
use tauri::{Emitter, Listener, Manager};

use crate::state::DictationStatus;
use crate::{MutexExt, State};

/// How long a closed `main` window stays before it is released.
const RELEASE_DELAY: Duration = Duration::from_secs(5);
/// A page that does not answer a handoff in this time is treated as gone.
const YIELD_TIMEOUT: Duration = Duration::from_millis(1500);
/// A new owner that never reports its listeners is replaced by `main`.
const LISTEN_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Page {
    Main,
    Overlay,
}

impl Page {
    fn label(self) -> &'static str {
        match self {
            Self::Main => "main",
            Self::Overlay => "overlay",
        }
    }

    fn from_label(label: &str) -> Option<Self> {
        match label {
            "main" => Some(Self::Main),
            "overlay" => Some(Self::Overlay),
            _ => None,
        }
    }
}

/// An event only the owner acts on.
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Signal {
    HoldStart(Value),
    HoldStop,
    HoldOverStart,
    HoldOverEnd,
    Toggle(Value),
    Escape,
    /// A finished transcription. The page drops a repeat by its recording id.
    Completed(Value),
}

/// Something only the `main` page can do.
#[derive(Clone, Debug, PartialEq)]
enum MainRequest {
    OpenSettings(Value),
    AcceptMeetingSuggestion(Value),
    CheckForUpdates,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Handoff {
    id: u64,
    to: Page,
}

/// The ownership rules, without Tauri.
#[derive(Debug)]
struct Owner {
    page: Page,
    /// The owner has registered its listeners.
    listening: bool,
    handoff: Option<Handoff>,
    last_id: u64,
    /// The trigger key is physically held over the current recording.
    holding: bool,
    held: Vec<Signal>,
    for_main: Vec<MainRequest>,
}

impl Owner {
    const fn new() -> Self {
        Self {
            page: Page::Main,
            // The launch page has always received its events directly.
            listening: true,
            handoff: None,
            last_id: 0,
            holding: false,
            held: Vec::new(),
            for_main: Vec::new(),
        }
    }

    /// The signal to emit now, or `None` when it is held for the next owner.
    fn signal(&mut self, signal: Signal) -> Option<Signal> {
        match signal {
            Signal::HoldStart(_) | Signal::HoldOverStart => self.holding = true,
            Signal::HoldStop | Signal::HoldOverEnd | Signal::Toggle(_) | Signal::Escape => {
                self.holding = false;
            }
            Signal::Completed(_) => {}
        }
        if self.listening {
            return Some(signal);
        }
        self.held.push(signal);
        None
    }

    fn begin(&mut self, to: Page) -> Handoff {
        self.last_id += 1;
        let handoff = Handoff {
            id: self.last_id,
            to,
        };
        self.handoff = Some(handoff);
        self.listening = false;
        handoff
    }

    /// Give `handoff.to` ownership, unless a newer handoff replaced it.
    fn finish(&mut self, handoff: Handoff) -> bool {
        if self.handoff != Some(handoff) {
            return false;
        }
        self.handoff = None;
        self.page = handoff.to;
        true
    }

    /// Keep the current owner, which never stopped listening.
    fn abort(&mut self, handoff: Handoff) -> Vec<Signal> {
        if self.handoff != Some(handoff) {
            return Vec::new();
        }
        self.handoff = None;
        self.listening = true;
        std::mem::take(&mut self.held)
    }

    /// The yielding page already saved these recordings. One that finished as
    /// the handoff began was both heard by that page and held here.
    fn forget_completed(&mut self, recording_ids: &[u64]) {
        self.held.retain(|signal| match signal {
            Signal::Completed(payload) => payload
                .get("recordingId")
                .and_then(Value::as_u64)
                .is_none_or(|id| !recording_ids.contains(&id)),
            _ => true,
        });
    }

    /// `page` registered its listeners: what it missed, in order.
    fn listening(&mut self, page: Page) -> (Vec<Signal>, Vec<MainRequest>) {
        if self.page != page || self.handoff.is_some() || self.listening {
            return (Vec::new(), Vec::new());
        }
        self.listening = true;
        let requests = if page == Page::Main {
            std::mem::take(&mut self.for_main)
        } else {
            Vec::new()
        };
        (std::mem::take(&mut self.held), requests)
    }

    /// Queue `request` unless `main` is listening and heard it itself.
    fn request_main(&mut self, request: MainRequest) -> bool {
        if self.page == Page::Main && self.listening {
            return false;
        }
        self.for_main.push(request);
        true
    }

    /// Whether `page` may change owner-only native state such as the hotkeys.
    fn may_control(&self, page: Option<Page>) -> bool {
        page == Some(self.page) && self.handoff.is_none()
    }
}

static OWNER: Mutex<Owner> = Mutex::new(Owner::new());

/// The waiting side of the handoff in progress.
static YIELDED: Mutex<Option<(u64, tokio::sync::oneshot::Sender<()>)>> = Mutex::new(None);

/// What the `main` page last reported, and which release attempt is current.
#[derive(Debug)]
struct Release {
    releasable: bool,
    attempt: u64,
}

static RELEASE: Mutex<Release> = Mutex::new(Release {
    releasable: false,
    attempt: 0,
});

fn emit_signal(app: &tauri::AppHandle, signal: Signal) {
    let _ = match signal {
        Signal::HoldStart(payload) => app.emit("hold-down-start", payload),
        Signal::HoldStop => app.emit("hold-down-stop", ()),
        Signal::HoldOverStart => app.emit("hold-over-recording-start", ()),
        Signal::HoldOverEnd => app.emit("hold-over-recording-end", ()),
        Signal::Toggle(payload) => app.emit("double-tap-toggle", payload),
        Signal::Escape => app.emit("escape-cancel", ()),
        Signal::Completed(payload) => app.emit("transcription-complete", payload),
    };
}

fn emit_main_request(app: &tauri::AppHandle, request: MainRequest) {
    let _ = match request {
        MainRequest::OpenSettings(payload) => app.emit_to("main", "open-settings", payload),
        MainRequest::AcceptMeetingSuggestion(payload) => {
            app.emit_to("main", "accept-meeting-suggestion", payload)
        }
        MainRequest::CheckForUpdates => app.emit_to("main", "check-for-updates-requested", ()),
    };
}

/// Deliver a hotkey signal to the owner. The lock is held across the emit so a
/// held signal can never be overtaken by a newer one.
pub(crate) fn signal(app: &tauri::AppHandle, signal: Signal) {
    let mut owner = OWNER.lock_or_recover();
    if let Some(signal) = owner.signal(signal) {
        emit_signal(app, signal);
    }
}

/// Whether the page `label` may change the hotkeys. A page that is being
/// replaced still runs its unmount cleanup, which must not disarm them.
pub(crate) fn controls_hotkeys(label: &str) -> bool {
    OWNER.lock_or_recover().may_control(Page::from_label(label))
}

pub(crate) fn initialize(app: &tauri::AppHandle) {
    // Completions are broadcast by the pipeline. Keep a copy while no page is
    // listening; a page that heard the broadcast anyway drops the repeat.
    app.listen_any("transcription-complete", |event| {
        let mut owner = OWNER.lock_or_recover();
        if owner.listening {
            return;
        }
        if let Ok(payload) = serde_json::from_str::<Value>(event.payload()) {
            owner.held.push(Signal::Completed(payload));
        }
    });
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct OwnerClaim {
    status: DictationStatus,
    /// The current recording is being held, so silence must not end it.
    holding: bool,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct YieldRequest {
    page: &'static str,
    handoff: u64,
}

/// Take ownership. `main` may always take it; the overlay only while a closed
/// `main` window is waiting to be released.
#[tauri::command]
pub(crate) async fn claim_dictation_owner(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<OwnerClaim, String> {
    let to = Page::from_label(window.label()).ok_or("This window cannot own dictation")?;
    // A reloaded overlay page takes its own role back; `main` is already gone.
    let releasing = to == Page::Overlay && !overlay_owns_dictation();
    if releasing && !main_can_be_released(&app) {
        return Err("The main window is in use".into());
    }
    let (handoff, from) = {
        let mut owner = OWNER.lock_or_recover();
        (owner.begin(to), owner.page)
    };
    if from != to && app.get_webview_window(from.label()).is_some() {
        wait_for_yield(&app, from, handoff.id).await;
    }
    // The window may have been reopened, or a dictation started, meanwhile.
    if releasing && !main_can_be_released(&app) {
        let mut owner = OWNER.lock_or_recover();
        for signal in owner.abort(handoff) {
            emit_signal(&app, signal);
        }
        return Err("The main window is in use again".into());
    }
    let holding = {
        let mut owner = OWNER.lock_or_recover();
        if !owner.finish(handoff) {
            return Err("Another page took over".into());
        }
        owner.holding
    };
    watch_listening(app.clone(), handoff.id);
    if releasing {
        crate::commands::native_window::destroy_released_main_window(&app);
    }
    tracing::info!(target: "system", page = to.label(), "dictation owner changed");
    let status = app
        .state::<State>()
        .app_state
        .dictation
        .lock_or_recover()
        .status;
    Ok(OwnerClaim { status, holding })
}

async fn wait_for_yield(app: &tauri::AppHandle, from: Page, handoff: u64) {
    let (sender, receiver) = tokio::sync::oneshot::channel();
    *YIELDED.lock_or_recover() = Some((handoff, sender));
    let _ = app.emit_to(
        from.label(),
        "dictation-owner-yield",
        YieldRequest {
            page: from.label(),
            handoff,
        },
    );
    if tokio::time::timeout(YIELD_TIMEOUT, receiver).await.is_err() {
        tracing::warn!(target: "system", page = from.label(), "dictation owner did not answer a handoff");
    }
}

/// The old owner saved its data, including the recordings in `completed`, and
/// stopped.
#[tauri::command]
pub(crate) fn dictation_owner_yielded(handoff: u64, completed: Vec<u64>) {
    let mut waiting = YIELDED.lock_or_recover();
    if waiting.as_ref().is_some_and(|(id, _)| *id == handoff) {
        OWNER.lock_or_recover().forget_completed(&completed);
        if let Some((_, sender)) = waiting.take() {
            let _ = sender.send(());
        }
    }
}

/// The new owner registered its listeners.
#[tauri::command]
pub(crate) fn dictation_owner_listening(app: tauri::AppHandle, window: tauri::WebviewWindow) {
    if let Some(page) = Page::from_label(window.label()) {
        set_listening(&app, page);
    }
}

fn set_listening(app: &tauri::AppHandle, page: Page) {
    let mut owner = OWNER.lock_or_recover();
    let (signals, requests) = owner.listening(page);
    for signal in signals {
        emit_signal(app, signal);
    }
    for request in requests {
        emit_main_request(app, request);
    }
}

/// Whether the overlay page should be running dictation. Asked when it loads.
#[tauri::command]
pub(crate) fn overlay_owns_dictation() -> bool {
    OWNER.lock_or_recover().page == Page::Overlay
}

/// Bring `main` back when the overlay page claimed dictation and then failed.
fn watch_listening(app: tauri::AppHandle, handoff: u64) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(LISTEN_TIMEOUT).await;
        let stuck = {
            let owner = OWNER.lock_or_recover();
            owner.last_id == handoff && !owner.listening && owner.page == Page::Overlay
        };
        if stuck {
            tracing::warn!(target: "system", "overlay never started dictation; restoring the main page");
            crate::commands::native_window::wake_main_window(&app);
        }
    });
}

/// Ask `main` for something the overlay page cannot do. The page is created
/// hidden when it is gone; a request that needs a window shows it itself.
#[tauri::command]
pub(crate) fn forward_to_main(
    app: tauri::AppHandle,
    event: String,
    payload: Value,
) -> Result<(), String> {
    let request = match event.as_str() {
        "open-settings" => MainRequest::OpenSettings(payload),
        "accept-meeting-suggestion" => MainRequest::AcceptMeetingSuggestion(payload),
        "check-for-updates-requested" => MainRequest::CheckForUpdates,
        _ => return Err("Unknown main window request".into()),
    };
    if OWNER.lock_or_recover().request_main(request) {
        crate::commands::native_window::wake_main_window(&app);
    }
    Ok(())
}

/// Load `main` without showing it, for work that is due while it is closed.
#[tauri::command]
pub(crate) fn wake_main_window(app: tauri::AppHandle) {
    crate::commands::native_window::wake_main_window(&app);
}

/// `main` reports whether it has anything left to do. Only a page that says so
/// is ever released: downloads, file queues and setup live in that page.
#[tauri::command]
pub(crate) fn set_main_window_releasable(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    releasable: bool,
) {
    if window.label() != "main" {
        return;
    }
    RELEASE.lock_or_recover().releasable = releasable;
    schedule_release(&app);
}

fn native_side_is_idle(app: &tauri::AppHandle) -> bool {
    let state = app.state::<State>();
    let dictation_idle =
        state.app_state.dictation.lock_or_recover().status == DictationStatus::Idle;
    dictation_idle
        && !state.benchmark.is_running()
        && !state
            .app_state
            .file_transcribing
            .load(std::sync::atomic::Ordering::SeqCst)
        && !state
            .app_state
            .meeting_active
            .load(std::sync::atomic::Ordering::SeqCst)
}

fn main_can_be_released(app: &tauri::AppHandle) -> bool {
    RELEASE.lock_or_recover().releasable
        && crate::commands::native_window::main_window_is_closed()
        && native_side_is_idle(app)
}

/// Offer a closed `main` window's work to the overlay page, and keep offering
/// while the window stays closed: a short recording only postpones it.
pub(crate) fn schedule_release(app: &tauri::AppHandle) {
    let attempt = {
        let mut release = RELEASE.lock_or_recover();
        release.attempt += 1;
        if !release.releasable {
            return;
        }
        release.attempt
    };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(RELEASE_DELAY).await;
            {
                let release = RELEASE.lock_or_recover();
                if release.attempt != attempt || !release.releasable {
                    return;
                }
            }
            if !crate::commands::native_window::main_window_is_closed()
                || app.get_webview_window("main").is_none()
            {
                return;
            }
            if main_can_be_released(&app) {
                let _ = app.emit_to("overlay", "dictation-owner-start", ());
            }
        }
    });
}

/// A new `main` page starts with work to do until it says otherwise.
pub(crate) fn main_page_created() {
    let mut release = RELEASE.lock_or_recover();
    release.releasable = false;
    release.attempt += 1;
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MainPageBoot {
    /// Native state is already configured; the page must claim ownership
    /// instead of initializing it.
    resumed: bool,
    visible: bool,
}

#[tauri::command]
pub(crate) fn main_page_boot() -> MainPageBoot {
    MainPageBoot {
        resumed: crate::commands::native_window::main_window_was_recreated(),
        visible: crate::commands::native_window::main_window_is_wanted(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn completed(id: u64) -> Signal {
        Signal::Completed(json!({ "recordingId": id }))
    }

    #[test]
    fn the_launch_page_receives_every_signal_directly() {
        let mut owner = Owner::new();
        let start = Signal::HoldStart(json!({ "gestureToken": "a" }));
        assert_eq!(owner.signal(start.clone()), Some(start));
        assert_eq!(owner.signal(Signal::HoldStop), Some(Signal::HoldStop));
        assert!(owner.held.is_empty());
    }

    #[test]
    fn signals_during_a_handoff_reach_the_new_owner_once_and_in_order() {
        let mut owner = Owner::new();
        let handoff = owner.begin(Page::Overlay);
        let start = Signal::HoldStart(Value::Null);
        assert_eq!(owner.signal(start.clone()), None);
        assert!(owner.finish(handoff));
        // Owned, but the page is still registering its listeners.
        assert_eq!(owner.signal(Signal::HoldStop), None);
        assert_eq!(owner.signal(completed(7)), None);
        // The old page cannot drain what belongs to the new one.
        assert!(owner.listening(Page::Main).0.is_empty());
        assert_eq!(
            owner.listening(Page::Overlay).0,
            vec![start, Signal::HoldStop, completed(7)]
        );
        assert!(owner.listening(Page::Overlay).0.is_empty());
        assert_eq!(owner.signal(Signal::Escape), Some(Signal::Escape));
    }

    #[test]
    fn a_recording_the_old_owner_saved_is_not_delivered_again() {
        let mut owner = Owner::new();
        let handoff = owner.begin(Page::Overlay);
        owner.signal(completed(4));
        owner.signal(Signal::HoldStop);
        owner.signal(completed(5));
        owner.forget_completed(&[3, 4]);
        owner.finish(handoff);
        assert_eq!(
            owner.listening(Page::Overlay).0,
            vec![Signal::HoldStop, completed(5)]
        );
    }

    #[test]
    fn an_aborted_handoff_returns_held_signals_to_the_same_owner() {
        let mut owner = Owner::new();
        let handoff = owner.begin(Page::Overlay);
        assert_eq!(owner.signal(Signal::Toggle(Value::Null)), None);
        assert_eq!(owner.abort(handoff), vec![Signal::Toggle(Value::Null)]);
        assert_eq!(owner.page, Page::Main);
        assert_eq!(owner.signal(Signal::Escape), Some(Signal::Escape));
    }

    #[test]
    fn a_newer_handoff_replaces_an_older_one() {
        let mut owner = Owner::new();
        let release = owner.begin(Page::Overlay);
        let reopen = owner.begin(Page::Main);
        assert!(!owner.finish(release));
        assert!(owner.abort(release).is_empty());
        assert!(!owner.listening, "the reopen is still in progress");
        assert!(owner.finish(reopen));
        assert_eq!(owner.page, Page::Main);
    }

    #[test]
    fn only_the_settled_owner_controls_the_hotkeys() {
        let mut owner = Owner::new();
        assert!(owner.may_control(Some(Page::Main)));
        assert!(!owner.may_control(Some(Page::Overlay)));
        assert!(!owner.may_control(None));
        let handoff = owner.begin(Page::Overlay);
        // The yielding page unmounts now; its cleanup must not disarm them.
        assert!(!owner.may_control(Some(Page::Main)));
        assert!(owner.finish(handoff));
        assert!(owner.may_control(Some(Page::Overlay)));
        assert!(!owner.may_control(Some(Page::Main)));
    }

    #[test]
    fn a_hold_is_reported_to_the_next_owner_until_it_ends() {
        let mut owner = Owner::new();
        owner.signal(Signal::HoldStart(Value::Null));
        assert!(owner.holding);
        owner.signal(completed(1));
        assert!(owner.holding);
        for end in [
            Signal::HoldStop,
            Signal::HoldOverEnd,
            Signal::Toggle(Value::Null),
            Signal::Escape,
        ] {
            owner.signal(Signal::HoldOverStart);
            assert!(owner.holding);
            owner.signal(end);
            assert!(!owner.holding);
        }
    }

    #[test]
    fn requests_wait_for_a_main_page_that_is_listening() {
        let mut owner = Owner::new();
        assert!(!owner.request_main(MainRequest::CheckForUpdates));
        let handoff = owner.begin(Page::Overlay);
        owner.finish(handoff);
        owner.listening(Page::Overlay);
        let accept = MainRequest::AcceptMeetingSuggestion(json!({ "token": "t" }));
        assert!(owner.request_main(accept.clone()));
        let handoff = owner.begin(Page::Main);
        owner.finish(handoff);
        assert_eq!(owner.listening(Page::Main).1, vec![accept]);
        assert!(owner.for_main.is_empty());
    }

    #[test]
    fn other_windows_never_own_dictation() {
        assert_eq!(Page::from_label("diagnostics"), None);
        assert_eq!(Page::from_label("dictation-preview"), None);
        assert_eq!(Page::from_label("main"), Some(Page::Main));
    }
}
