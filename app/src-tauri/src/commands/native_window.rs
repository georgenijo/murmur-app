//! Shared NSWindow treatment for non-activating, always-on-top surfaces.
//!
//! Both the notch overlay (`commands/overlay.rs`) and the transform review
//! popover (`commands/transform_popover.rs`) need a window that floats above
//! the menu bar without ever activating the app (which would steal focus from
//! whatever the user was typing into). This module holds that one shared
//! NSWindow-level treatment so the two windows cannot drift apart. It also
//! owns native main-window chrome adjustments that AppKit renders outside the
//! web view.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;

/// Place AppKit's real buttons in window points, independent of webview zoom
/// and display backing scale. The CSS header height arrives from the renderer.
#[cfg(target_os = "macos")]
pub(crate) fn position_traffic_lights(window: &tauri::WebviewWindow, top: f64) {
    use tauri::Manager;
    let window = window.clone();
    let handle = window.app_handle().clone();
    let _ = handle.run_on_main_thread(crate::main_thread_watch::job(
        "native_window.position_traffic_lights",
        move || {
            use objc2_app_kit::{NSWindow, NSWindowButton, NSWindowStyleMask};
            use objc2_foundation::NSPoint;
            debug_assert!(objc2_foundation::MainThreadMarker::new().is_some());
            let Ok(ptr) = window.ns_window() else {
                return;
            };
            let native: &NSWindow = unsafe { &*ptr.cast() };
            if native.styleMask().contains(NSWindowStyleMask::FullScreen) {
                return;
            }
            let Some(close) = native.standardWindowButton(NSWindowButton::CloseButton) else {
                return;
            };
            // SAFETY: AppKit view hierarchy access stays on the main thread.
            let Some(parent) = (unsafe { close.superview() }) else {
                return;
            };
            // Enlarge the titlebar's hit area as well as moving its buttons. A
            // position below AppKit's default 28pt titlebar must remain clickable.
            if let Some(container) = unsafe { parent.superview() } {
                let mut frame = container.frame();
                frame.size.height = (top + 7.0) * 2.0;
                frame.origin.y = native.frame().size.height - frame.size.height;
                container.setFrame(frame);
            }
            let close_x = close.frame().origin.x;
            let buttons = [
                NSWindowButton::CloseButton,
                NSWindowButton::MiniaturizeButton,
                NSWindowButton::ZoomButton,
            ];
            let positions: Vec<_> = buttons
                .into_iter()
                .filter_map(|kind| {
                    native.standardWindowButton(kind).map(|button| {
                        let offset = button.frame().origin.x - close_x;
                        (button, offset)
                    })
                })
                .collect();
            for (button, offset) in positions {
                let target = NSPoint::new(
                    crate::window_state::TRAFFIC_LIGHT_X + offset,
                    native.frame().size.height - top - button.frame().size.height,
                );
                button.setFrameOrigin(parent.convertPoint_fromView(target, None));
            }
        },
    ));
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn position_traffic_lights(_window: &tauri::WebviewWindow, _top: f64) {}

/// Remove AppKit's automatic line between the overlay title bar and web
/// content. Murmur's header and history toolbar are intentionally one
/// continuous surface.
#[cfg(target_os = "macos")]
pub(crate) fn hide_titlebar_separator(window: &tauri::WebviewWindow) {
    use tauri::Manager;
    let window = window.clone();
    let handle = window.app_handle().clone();
    if let Err(error) = handle.run_on_main_thread(crate::main_thread_watch::job(
        "native_window.hide_titlebar_separator",
        move || {
            apply_hidden_titlebar_separator_on_main(&window);
        },
    )) {
        tracing::warn!(
            target: "system",
            "hide_titlebar_separator: run_on_main_thread failed: {}",
            error
        );
    }
}

#[cfg(target_os = "macos")]
fn apply_hidden_titlebar_separator_on_main(window: &tauri::WebviewWindow) {
    debug_assert!(
        objc2_foundation::MainThreadMarker::new().is_some(),
        "NSWindow mutation must run on the main thread"
    );
    if let Ok(ptr) = window.ns_window() {
        let ns_window: &objc2_app_kit::NSWindow = unsafe { &*(ptr.cast()) };
        ns_window.setTitlebarSeparatorStyle(objc2_app_kit::NSTitlebarSeparatorStyle::None);
    }
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn hide_titlebar_separator(_window: &tauri::WebviewWindow) {}

/// Release cached HTTP/scheme responses held in Foundation's shared `NSURLCache`.
#[cfg(target_os = "macos")]
pub(crate) fn trim_shared_url_cache() {
    use objc2::msg_send;
    use objc2::runtime::{AnyClass, AnyObject};
    if let Some(cls) = AnyClass::get(c"NSURLCache") {
        // SAFETY: `+[NSURLCache sharedURLCache]` and `-[NSURLCache removeAllCachedResponses]`
        // are public, thread-safe Foundation APIs.
        unsafe {
            let cache: *mut AnyObject = msg_send![cls, sharedURLCache];
            if !cache.is_null() {
                let _: () = msg_send![cache, removeAllCachedResponses];
            }
        }
    }
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn trim_shared_url_cache() {}

/// Monotonic generation guarding hide and occlusion-hibernation handoffs so a
/// reveal always cancels any in-flight delayed hibernation or `window.hide()`.
static MAIN_VISIBILITY_GENERATION: AtomicU64 = AtomicU64::new(0);

/// True while the `main` window's React visual tree is unmounted and its
/// `WKWebView` subview is collapsed to `1x1` (either closed to the menu bar,
/// minimized, `Cmd+H` hidden, or fully occluded on another Space / behind
/// another window).
static MAIN_HIBERNATED: AtomicBool = AtomicBool::new(false);

/// True from the user closing `main` until it is shown again. Unlike
/// [`MAIN_HIBERNATED`] this excludes a minimized, covered or `Cmd+H` window,
/// which must come back exactly as it was.
static MAIN_CLOSED: AtomicBool = AtomicBool::new(false);

/// `main` was built again after launch, so native state is already configured.
static MAIN_RECREATED: AtomicBool = AtomicBool::new(false);

/// A recreated `main` page has not painted yet, so showing it would flash an
/// empty window. Always false for the launch window, which has its own gate.
static MAIN_UNPAINTED: AtomicBool = AtomicBool::new(false);

/// Show `main` as soon as it has painted.
static SHOW_WHEN_PAINTED: AtomicBool = AtomicBool::new(false);

/// One `main` window is built at a time.
static MAIN_CREATE_GATE: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// A recreated page that never paints is shown anyway after this long.
const PAINT_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(5);

/// Set once `window_state::reveal_once` (or an explicit `show_main_window`) has
/// shown `main` for the first time, preventing pre-first-paint occlusion
/// notifications from collapsing the webview before initial layout completes.
#[cfg(target_os = "macos")]
static MAIN_REVEALED_ONCE: AtomicBool = AtomicBool::new(false);

#[cfg(target_os = "macos")]
const OCCLUSION_HIBERNATE_DELAY: std::time::Duration = std::time::Duration::from_secs(5);
#[cfg(target_os = "macos")]
const IMMEDIATE_HIDE_HIBERNATE_DELAY: std::time::Duration = std::time::Duration::from_millis(150);

#[cfg(target_os = "macos")]
fn set_ns_window_alpha(window: &tauri::WebviewWindow, alpha: f64) {
    if let Ok(ptr) = window.ns_window() {
        let ns_window: &objc2_app_kit::NSWindow = unsafe { &*(ptr.cast()) };
        ns_window.setAlphaValue(alpha);
    }
}

/// True when `main` has zero visible pixels on screen (closed/ordered-out,
/// minimized, app hidden via `Cmd+H`, on another macOS Space, or 100% covered
/// by other windows). Partial visibility still counts as visible.
#[cfg(target_os = "macos")]
fn main_window_occlusion_state(window: &tauri::WebviewWindow) -> (bool, bool) {
    use objc2_app_kit::{NSApplication, NSWindow, NSWindowOcclusionState};
    let Some(mtm) = objc2_foundation::MainThreadMarker::new() else {
        return (false, false);
    };
    let app_hidden = NSApplication::sharedApplication(mtm).isHidden();
    let Ok(ptr) = window.ns_window() else {
        return (app_hidden, app_hidden);
    };
    let ns_window: &NSWindow = unsafe { &*(ptr.cast()) };
    let ordered_in = ns_window.isVisible();
    let miniaturized = ns_window.isMiniaturized();
    let screen_visible = ns_window
        .occlusionState()
        .contains(NSWindowOcclusionState::Visible);
    let immediate = app_hidden || miniaturized || !ordered_in;
    let occluded = immediate || !screen_visible;
    (occluded, immediate)
}

/// Shrink or restore the `WKWebView` subview frame without touching the parent
/// `NSWindow` bounds (so saved window geometry is untouched and no `NSWindow`
/// resize event fires). Shrinking to `1x1` lets WebKit commit a 1x1 layer tree
/// and drop the ~40-75 MB of Retina tile IOSurfaces (`owned unmapped (graphics)`)
/// while the window is hidden or occluded.
#[cfg(target_os = "macos")]
fn set_webview_frame_collapsed(window: &tauri::WebviewWindow, collapsed: bool) {
    use objc2::msg_send;
    use objc2::runtime::AnyObject;
    use objc2_foundation::{NSPoint, NSRect, NSSize};
    let _ = window.with_webview(move |webview| {
        let wk: *mut AnyObject = webview.inner().cast();
        if wk.is_null() {
            return;
        }
        // SAFETY: `with_webview` runs on the AppKit main thread and `wk` is
        // the window's live `WKWebView` (`NSView` subclass).
        unsafe {
            // NSViewWidthSizable (2) | NSViewHeightSizable (16) = 18.
            const AUTORESIZE_WIDTH_HEIGHT: usize = 2 | 16;
            if collapsed {
                let _: () = msg_send![wk, setAutoresizingMask: 0usize];
                let tiny = NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(1.0, 1.0));
                let _: () = msg_send![wk, setFrame: tiny];
                let _: () = msg_send![wk, layoutSubtreeIfNeeded];
            } else {
                let superview: *mut AnyObject = msg_send![wk, superview];
                if !superview.is_null() {
                    let bounds: NSRect = msg_send![superview, bounds];
                    let _: () = msg_send![wk, setFrame: bounds];
                }
                let _: () = msg_send![wk, setAutoresizingMask: AUTORESIZE_WIDTH_HEIGHT];
                let _: () = msg_send![wk, layoutSubtreeIfNeeded];
            }
        }
    });
}

/// Draw a small overlay webview on the CPU. The first repaint of any text makes
/// WebKit set up a ~73 MB GPU drawing context, which it then holds throughout a
/// dictation; for a pill-sized surface CPU drawing costs no measurable extra
/// time. Transforms and opacity still animate on the compositor. Uses the
/// private `_setAcceleratedDrawingEnabled:`, skipped if Apple removes it.
#[cfg(target_os = "macos")]
pub(crate) fn draw_overlay_on_cpu<R: tauri::Runtime>(window: &tauri::WebviewWindow<R>) {
    use objc2::runtime::AnyObject;
    use objc2::{msg_send, sel};
    let _ = window.with_webview(|webview| {
        let wk: *mut AnyObject = webview.inner().cast();
        if wk.is_null() {
            return;
        }
        // SAFETY: `with_webview` runs on the main thread with the live
        // `WKWebView`, whose configuration always has preferences.
        unsafe {
            let configuration: *mut AnyObject = msg_send![wk, configuration];
            let preferences: *mut AnyObject = msg_send![configuration, preferences];
            let setter = sel!(_setAcceleratedDrawingEnabled:);
            let responds: bool = msg_send![preferences, respondsToSelector: setter];
            if responds {
                let _: () = msg_send![preferences, _setAcceleratedDrawingEnabled: false];
            }
        }
    });
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn draw_overlay_on_cpu<R: tauri::Runtime>(_window: &tauri::WebviewWindow<R>) {}

/// Notify the `main` webview whether its native window is visible so it can
/// unmount heavy visual surfaces (DOM, compositor layers, decoded images) while
/// hidden or occluded and remount them immediately on reveal.
pub(crate) fn emit_main_window_visibility(window: &tauri::WebviewWindow, visible: bool) {
    use tauri::Emitter;
    let _ = window.emit_to("main", "main-window-visibility", visible);
}

#[cfg(target_os = "macos")]
fn resume_main_window_on_main(window: &tauri::WebviewWindow) {
    use tauri::Manager;
    super::space_visit::end(window.app_handle());
    MAIN_VISIBILITY_GENERATION.fetch_add(1, Ordering::SeqCst);
    MAIN_CLOSED.store(false, Ordering::SeqCst);
    let was_hibernated = MAIN_HIBERNATED.swap(false, Ordering::SeqCst);
    set_webview_frame_collapsed(window, false);
    set_ns_window_alpha(window, 1.0);
    if was_hibernated {
        emit_main_window_visibility(window, true);
    }
}

#[cfg(target_os = "macos")]
fn schedule_occlusion_hibernation(handle: tauri::AppHandle, delay: std::time::Duration) {
    use tauri::Manager;
    if MAIN_HIBERNATED.load(Ordering::SeqCst) {
        return;
    }
    let generation = MAIN_VISIBILITY_GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(delay).await;
        if MAIN_VISIBILITY_GENERATION.load(Ordering::SeqCst) != generation {
            return;
        }
        let main_handle = handle.clone();
        let _ = handle.run_on_main_thread(crate::main_thread_watch::job(
            "native_window.occlusion_hibernate",
            move || {
                if MAIN_VISIBILITY_GENERATION.load(Ordering::SeqCst) != generation {
                    return;
                }
                let Some(win) = main_handle.get_webview_window("main") else {
                    return;
                };
                let (occluded, _) = main_window_occlusion_state(&win);
                if !occluded {
                    return;
                }
                if !MAIN_HIBERNATED.swap(true, Ordering::SeqCst) {
                    emit_main_window_visibility(&win, false);
                    set_webview_frame_collapsed(&win, true);
                    trim_shared_url_cache();
                    crate::alloc::release_unused_memory();
                    super::space_visit::schedule(main_handle.clone(), move || {
                        MAIN_HIBERNATED.load(Ordering::SeqCst)
                            && MAIN_VISIBILITY_GENERATION.load(Ordering::SeqCst) == generation
                    });
                }
            },
        ));
    });
}

#[cfg(target_os = "macos")]
fn handle_main_window_occlusion_on_main(window: &tauri::WebviewWindow) {
    use tauri::Manager;
    if !MAIN_REVEALED_ONCE.load(Ordering::SeqCst) || super::space_visit::in_progress() {
        return;
    }
    let (occluded, immediate) = main_window_occlusion_state(window);
    if !occluded {
        resume_main_window_on_main(window);
    } else if !MAIN_HIBERNATED.load(Ordering::SeqCst) {
        let delay = if immediate {
            IMMEDIATE_HIDE_HIBERNATE_DELAY
        } else {
            OCCLUSION_HIBERNATE_DELAY
        };
        schedule_occlusion_hibernation(window.app_handle().clone(), delay);
    }
}

#[cfg(target_os = "macos")]
fn hibernate_main_window_immediately_on_main(window: &tauri::WebviewWindow) {
    if !MAIN_REVEALED_ONCE.load(Ordering::SeqCst) {
        return;
    }
    MAIN_VISIBILITY_GENERATION.fetch_add(1, Ordering::SeqCst);
    if !MAIN_HIBERNATED.swap(true, Ordering::SeqCst) {
        emit_main_window_visibility(window, false);
        set_webview_frame_collapsed(window, true);
        trim_shared_url_cache();
        crate::alloc::release_unused_memory();
    }
}

#[cfg(target_os = "macos")]
thread_local! {
    /// The current `main` window's observers. Main thread only.
    static MAIN_OBSERVERS: std::cell::RefCell<
        Vec<objc2::rc::Retained<objc2::runtime::ProtocolObject<dyn objc2::runtime::NSObjectProtocol>>>,
    > = const { std::cell::RefCell::new(Vec::new()) };
}

#[cfg(target_os = "macos")]
fn remove_main_window_observers() {
    let center = objc2_foundation::NSNotificationCenter::defaultCenter();
    for observer in MAIN_OBSERVERS.take() {
        // SAFETY: the token came from this center's `addObserverForName`.
        unsafe { center.removeObserver(observer.as_ref()) };
    }
}

/// Observe macOS window occlusion, minimize, and `Cmd+H` hide transitions on
/// `main` so Murmur sheds its Retina backing tiles and visual DOM whenever the
/// window has zero visible pixels on screen (another Space, covered behind
/// other apps, minimized, or hidden), not only on red-X close.
#[cfg(target_os = "macos")]
pub(crate) fn install_main_window_visibility_observers(window: &tauri::WebviewWindow) {
    use tauri::Manager;
    let handle = window.app_handle().clone();
    let _ = run_on_main_now_or_dispatch(
        window.app_handle(),
        "native_window.install_visibility_observers",
        move || {
            use objc2::runtime::AnyObject;
            use objc2_app_kit::{
                NSApplicationDidHideNotification, NSApplicationDidUnhideNotification,
                NSApplicationWillHideNotification, NSWindowDidChangeOcclusionStateNotification,
                NSWindowDidDeminiaturizeNotification, NSWindowDidMiniaturizeNotification,
                NSWindowWillMiniaturizeNotification,
            };
            use objc2_foundation::{NSNotification, NSNotificationCenter, NSOperationQueue};

            let Some(win) = handle.get_webview_window("main") else {
                return;
            };
            let Ok(ptr) = win.ns_window() else {
                return;
            };
            let ns_window_obj: &AnyObject = unsafe { &*(ptr.cast()) };
            let center = NSNotificationCenter::defaultCenter();
            remove_main_window_observers();

            let register_observer =
                |name: &objc2_foundation::NSNotificationName,
                 label: &'static str,
                 obj: Option<&AnyObject>,
                 immediate_hibernate: bool| {
                    let h = handle.clone();
                    let block =
                        block2::RcBlock::new(move |_note: std::ptr::NonNull<NSNotification>| {
                            crate::main_thread_watch::callback(label, || {
                                if let Some(w) = h.get_webview_window("main") {
                                    if immediate_hibernate {
                                        hibernate_main_window_immediately_on_main(&w);
                                    } else {
                                        handle_main_window_occlusion_on_main(&w);
                                    }
                                }
                            });
                        });
                    unsafe {
                        let observer = center.addObserverForName_object_queue_usingBlock(
                            Some(name),
                            obj,
                            Some(&NSOperationQueue::mainQueue()),
                            &block,
                        );
                        MAIN_OBSERVERS.with_borrow_mut(|observers| observers.push(observer));
                    }
                };

            unsafe {
                register_observer(
                    NSWindowDidChangeOcclusionStateNotification,
                    "native_window.occlusion_changed",
                    Some(ns_window_obj),
                    false,
                );
                register_observer(
                    NSWindowWillMiniaturizeNotification,
                    "native_window.will_miniaturize",
                    Some(ns_window_obj),
                    true,
                );
                register_observer(
                    NSWindowDidMiniaturizeNotification,
                    "native_window.miniaturized",
                    Some(ns_window_obj),
                    false,
                );
                register_observer(
                    NSWindowDidDeminiaturizeNotification,
                    "native_window.deminiaturized",
                    Some(ns_window_obj),
                    false,
                );
                register_observer(
                    NSApplicationWillHideNotification,
                    "native_window.app_will_hide",
                    None,
                    true,
                );
                register_observer(
                    NSApplicationDidHideNotification,
                    "native_window.app_hidden",
                    None,
                    false,
                );
                register_observer(
                    NSApplicationDidUnhideNotification,
                    "native_window.app_unhidden",
                    None,
                    false,
                );
            }
        },
    );
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn install_main_window_visibility_observers(_window: &tauri::WebviewWindow) {}

/// Periodic backstop called from the 60 s idle heartbeat in case an initial
/// hidden/occluded launch missed an occlusion transition notification.
#[cfg(target_os = "macos")]
pub(crate) fn check_main_window_occlusion(app_handle: &tauri::AppHandle) {
    use tauri::Manager;
    if MAIN_HIBERNATED.load(Ordering::SeqCst) {
        return;
    }
    let handle = app_handle.clone();
    let _ = app_handle.run_on_main_thread(crate::main_thread_watch::job(
        "native_window.check_occlusion",
        move || {
            if let Some(win) = handle.get_webview_window("main") {
                let (occluded, _) = main_window_occlusion_state(&win);
                if occluded {
                    handle_main_window_occlusion_on_main(&win);
                }
            }
        },
    ));
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn check_main_window_occlusion(_app_handle: &tauri::AppHandle) {}

/// Safety net: if macOS reveals/focuses `main` outside `show_main_window`
/// (e.g. Window menu, Mission Control, or Exposé), ensure the window alpha,
/// webview frame, and React UI are immediately restored.
pub(crate) fn ensure_main_window_resumed(window: &tauri::Window) {
    use tauri::Manager;
    #[cfg(target_os = "macos")]
    super::space_visit::end(window.app_handle());
    MAIN_VISIBILITY_GENERATION.fetch_add(1, Ordering::SeqCst);
    MAIN_CLOSED.store(false, Ordering::SeqCst);
    MAIN_HIBERNATED.store(false, Ordering::SeqCst);
    if let Some(webview_window) = window.app_handle().get_webview_window("main") {
        #[cfg(target_os = "macos")]
        {
            set_webview_frame_collapsed(&webview_window, false);
            set_ns_window_alpha(&webview_window, 1.0);
        }
        emit_main_window_visibility(&webview_window, true);
    }
}

/// Called by `window_state::reveal_once` once `main` is shown on launch.
pub(crate) fn mark_main_window_revealed(window: &tauri::WebviewWindow) {
    MAIN_CLOSED.store(false, Ordering::SeqCst);
    MAIN_VISIBILITY_GENERATION.fetch_add(1, Ordering::SeqCst);
    MAIN_HIBERNATED.store(false, Ordering::SeqCst);
    #[cfg(target_os = "macos")]
    {
        MAIN_REVEALED_ONCE.store(true, Ordering::SeqCst);
        set_webview_frame_collapsed(window, false);
        set_ns_window_alpha(window, 1.0);
    }
    emit_main_window_visibility(window, true);
}

/// Show and focus the `main` window and tell its webview to remount its UI.
pub(crate) fn show_main_window(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    if MAIN_UNPAINTED.load(Ordering::SeqCst) {
        // `main_window_painted` finishes this.
        SHOW_WHEN_PAINTED.store(true, Ordering::SeqCst);
        emit_main_window_visibility(window, true);
        return Ok(());
    }
    MAIN_CLOSED.store(false, Ordering::SeqCst);
    #[cfg(target_os = "macos")]
    {
        use tauri::Manager;
        let handle = window.app_handle().clone();
        let _ = run_on_main_now_or_dispatch(window.app_handle(), "space_visit.end", move || {
            super::space_visit::end(&handle);
        });
    }
    MAIN_VISIBILITY_GENERATION.fetch_add(1, Ordering::SeqCst);
    MAIN_HIBERNATED.store(false, Ordering::SeqCst);
    #[cfg(target_os = "macos")]
    {
        MAIN_REVEALED_ONCE.store(true, Ordering::SeqCst);
        set_webview_frame_collapsed(window, false);
        set_ns_window_alpha(window, 1.0);
    }
    emit_main_window_visibility(window, true);
    window.show()?;
    window.set_focus()
}

/// Whether the user closed `main` and it has not been shown since.
pub(crate) fn main_window_is_closed() -> bool {
    MAIN_CLOSED.load(Ordering::SeqCst) && !SHOW_WHEN_PAINTED.load(Ordering::SeqCst)
}

/// Whether this `main` page replaced an earlier one.
pub(crate) fn main_window_was_recreated() -> bool {
    MAIN_RECREATED.load(Ordering::SeqCst)
}

/// Whether the page should render its interface now.
pub(crate) fn main_window_is_wanted() -> bool {
    !MAIN_HIBERNATED.load(Ordering::SeqCst) || SHOW_WHEN_PAINTED.load(Ordering::SeqCst)
}

/// Show and focus `main`, building it first when it was released.
pub(crate) fn open_main_window(app: &tauri::AppHandle) {
    use tauri::Manager;
    match app.get_webview_window("main") {
        Some(window) => {
            if let Err(error) = show_main_window(&window) {
                tracing::warn!(target: "system", %error, "main window could not be shown");
            }
        }
        None => build_main_window(app, true),
    }
}

/// Make sure a `main` page exists, without showing it.
pub(crate) fn wake_main_window(app: &tauri::AppHandle) {
    use tauri::Manager;
    if app.get_webview_window("main").is_none() {
        build_main_window(app, false);
    }
}

/// Build the released `main` window again, hidden until its page has painted.
/// Webviews are built off the main thread, like the Diagnostics window.
fn build_main_window(app: &tauri::AppHandle, show: bool) {
    use tauri::Manager;
    let app = app.clone();
    drop(tauri::async_runtime::spawn_blocking(move || {
        let _gate = MAIN_CREATE_GATE
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some(window) = app.get_webview_window("main") {
            if show {
                let _ = show_main_window(&window);
            }
            return;
        }
        let Some(config) = app
            .config()
            .app
            .windows
            .iter()
            .find(|window| window.label == "main")
            .cloned()
        else {
            return;
        };
        MAIN_VISIBILITY_GENERATION.fetch_add(1, Ordering::SeqCst);
        MAIN_RECREATED.store(true, Ordering::SeqCst);
        MAIN_UNPAINTED.store(true, Ordering::SeqCst);
        MAIN_HIBERNATED.store(true, Ordering::SeqCst);
        MAIN_CLOSED.store(true, Ordering::SeqCst);
        SHOW_WHEN_PAINTED.store(show, Ordering::SeqCst);
        crate::dictation_owner::main_page_created();
        let window = match tauri::WebviewWindowBuilder::from_config(&app, &config)
            .and_then(|builder| builder.build())
        {
            Ok(window) => window,
            Err(error) => {
                MAIN_UNPAINTED.store(false, Ordering::SeqCst);
                SHOW_WHEN_PAINTED.store(false, Ordering::SeqCst);
                tracing::warn!(target: "system", %error, "main window could not be created");
                return;
            }
        };
        hide_titlebar_separator(&window);
        install_main_window_visibility_observers(&window);
        crate::window_state::restore_created(&window);
        tracing::info!(target: "system", show, "main window created");
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(PAINT_TIMEOUT).await;
            main_window_painted(&window);
        });
    }));
}

/// The page painted, or took too long: show the window if it was asked for.
pub(crate) fn main_window_painted(window: &tauri::WebviewWindow) {
    if !MAIN_UNPAINTED.swap(false, Ordering::SeqCst) {
        return;
    }
    if SHOW_WHEN_PAINTED.swap(false, Ordering::SeqCst) {
        if let Err(error) = show_main_window(window) {
            tracing::warn!(target: "system", %error, "main window could not be shown");
        }
    }
}

/// Destroy the closed `main` window once the overlay page owns dictation.
pub(crate) fn destroy_released_main_window(app: &tauri::AppHandle) {
    use tauri::Manager;
    let handle = app.clone();
    let _ = app.run_on_main_thread(crate::main_thread_watch::job(
        "native_window.release_main",
        move || {
            let Some(window) = handle.get_webview_window("main") else {
                return;
            };
            #[cfg(target_os = "macos")]
            {
                super::space_visit::end(&handle);
                remove_main_window_observers();
            }
            super::webview_close::close_before_destroy(&window);
            if let Err(error) = window.destroy() {
                tracing::warn!(target: "system", %error, "closed main window could not be destroyed");
                return;
            }
            tracing::info!(target: "system", "closed main window released");
            trim_shared_url_cache();
            #[cfg(target_os = "macos")]
            crate::alloc::release_unused_memory();
            // Reopened in the instant between the handoff and this job.
            if !MAIN_CLOSED.load(Ordering::SeqCst) {
                build_main_window(&handle, true);
            }
        },
    ));
}

/// Hide the `main` window on close request. Immediately conceals the window
/// visually (`alpha = 0`), tells the webview to unmount its DOM, collapses the
/// `WKWebView` subview to `1x1` while still ordered-in so WebKit commits the
/// 1x1 layer tree and releases ~40-75 MB of Retina backing tiles before
/// `orderOut:` freezes the layer tree, then hides the window and trims caches.
/// Any reopen cancels the pending hide via generation.
pub(crate) fn hide_main_window(window: &tauri::Window) {
    use tauri::Emitter;
    #[cfg(target_os = "macos")]
    use tauri::Manager;
    let generation = MAIN_VISIBILITY_GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    MAIN_HIBERNATED.store(true, Ordering::SeqCst);
    MAIN_CLOSED.store(true, Ordering::SeqCst);
    crate::dictation_owner::schedule_release(tauri::Manager::app_handle(window));
    #[cfg(not(target_os = "macos"))]
    let _ = generation;
    let _ = window.emit_to("main", "main-window-visibility", false);
    #[cfg(target_os = "macos")]
    if let Some(webview_window) = window.app_handle().get_webview_window("main") {
        set_ns_window_alpha(&webview_window, 0.0);
        set_webview_frame_collapsed(&webview_window, true);
        let handle = window.app_handle().clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(120)).await;
            if MAIN_VISIBILITY_GENERATION.load(Ordering::SeqCst) != generation {
                return;
            }
            let main_handle = handle.clone();
            let _ = handle.run_on_main_thread(move || {
                if MAIN_VISIBILITY_GENERATION.load(Ordering::SeqCst) != generation {
                    return;
                }
                if let Some(win) = main_handle.get_webview_window("main") {
                    let _ = win.hide();
                    set_ns_window_alpha(&win, 1.0);
                }
                trim_shared_url_cache();
                crate::alloc::release_unused_memory();
            });
        });
        return;
    }
    let _ = window.hide();
    trim_shared_url_cache();
    #[cfg(target_os = "macos")]
    crate::alloc::release_unused_memory();
}

/// Execute `f` synchronously when already on the AppKit main thread, or queue
/// it onto the main thread otherwise. Running synchronously during setup avoids
/// ordering an overlay window in before its `NSPanel` class, `NonactivatingPanel`
/// style mask, level, and `FullScreenAuxiliary` collection behavior are applied.
#[cfg(target_os = "macos")]
fn run_on_main_now_or_dispatch(
    handle: &tauri::AppHandle,
    job_name: &'static str,
    f: impl FnOnce() + Send + 'static,
) -> Result<(), tauri::Error> {
    if objc2_foundation::MainThreadMarker::new().is_some() {
        crate::main_thread_watch::job(job_name, f)();
        Ok(())
    } else {
        handle.run_on_main_thread(crate::main_thread_watch::job(job_name, f))
    }
}

/// Collection-behavior bitmask for always-ordered-in auxiliary surfaces
/// (notch/pill overlay and Live Words preview). Explicitly clears mutually
/// exclusive space, Exposé, window-cycle, full-screen, and Stage Manager bits
/// before applying `CanJoinAllSpaces | Stationary | IgnoresCycle |
/// FullScreenAuxiliary | CanJoinAllApplications`.
#[cfg(any(target_os = "macos", test))]
pub(crate) const OVERLAY_COLLECTION_BEHAVIOR_CLEAR_MASK: usize = (1 << 1) // MoveToActiveSpace
    | (1 << 2) // Managed
    | (1 << 3) // Transient
    | (1 << 5) // ParticipatesInCycle
    | (1 << 7) // FullScreenPrimary
    | (1 << 9) // FullScreenNone
    | (1 << 11) // FullScreenAllowsTiling
    | (1 << 12) // FullScreenDisallowsTiling
    | (1 << 16) // Primary
    | (1 << 17); // Auxiliary

#[cfg(any(target_os = "macos", test))]
pub(crate) const OVERLAY_COLLECTION_BEHAVIOR_SET_MASK: usize = (1 << 0) // CanJoinAllSpaces
    | (1 << 4) // Stationary
    | (1 << 6) // IgnoresCycle
    | (1 << 8) // FullScreenAuxiliary
    | (1 << 18); // CanJoinAllApplications

#[cfg(any(target_os = "macos", test))]
pub(crate) fn sanitize_overlay_collection_behavior_bits(current: usize) -> usize {
    (current & !OVERLAY_COLLECTION_BEHAVIOR_CLEAR_MASK) | OVERLAY_COLLECTION_BEHAVIOR_SET_MASK
}

#[cfg(target_os = "macos")]
fn overlay_panel_class() -> Option<&'static objc2::runtime::AnyClass> {
    use objc2::runtime::{AnyClass, AnyObject, Bool, ClassBuilder, Sel};
    use objc2::ClassType;
    use objc2_app_kit::{NSPanel, NSWindow};
    use std::sync::OnceLock;

    static PANEL_CLASS: OnceLock<Option<&'static AnyClass>> = OnceLock::new();
    *PANEL_CLASS.get_or_init(|| {
        let panel_super = NSPanel::class();
        let window_base = NSWindow::class();
        if panel_super.instance_size() != window_base.instance_size() {
            tracing::warn!(
                target: "system",
                panel_size = panel_super.instance_size(),
                window_size = window_base.instance_size(),
                "NSPanel instance size differs from NSWindow; skipping panel conversion"
            );
            return None;
        }
        if let Some(existing) = AnyClass::get(c"MurmurOverlayPanel") {
            return Some(existing);
        }
        let mut builder = ClassBuilder::new(c"MurmurOverlayPanel", panel_super)?;
        // Mirror TaoWindow's single `focusable: Bool` ivar so Tao's
        // `set_focusable` remains layout-compatible after `object_setClass`.
        builder.add_ivar::<Bool>(c"focusable");

        extern "C-unwind" fn can_become_main(_this: &AnyObject, _cmd: Sel) -> Bool {
            Bool::NO
        }
        extern "C-unwind" fn can_become_key(this: &AnyObject, _cmd: Sel) -> Bool {
            if let Some(ivar) = this.class().instance_variable(c"focusable") {
                // SAFETY: `focusable` is declared as `Bool` on both TaoWindow and MurmurOverlayPanel.
                unsafe { *ivar.load::<Bool>(this) }
            } else {
                Bool::NO
            }
        }
        unsafe {
            builder.add_method(
                objc2::sel!(canBecomeMainWindow),
                can_become_main as extern "C-unwind" fn(_, _) -> _,
            );
            builder.add_method(
                objc2::sel!(canBecomeKeyWindow),
                can_become_key as extern "C-unwind" fn(_, _) -> _,
            );
        }
        Some(builder.register())
    })
}

/// Convert a borderless Tao `NSWindow` into a non-activating `NSPanel` so macOS
/// WindowServer allows it to render over another app's Full-Screen Space even
/// while Murmur uses the `Regular` activation policy.
#[cfg(target_os = "macos")]
fn ensure_nonactivating_panel_on_main(ns_window: &objc2_app_kit::NSWindow) {
    use objc2::runtime::AnyObject;
    use objc2::ClassType;
    use objc2_app_kit::{NSPanel, NSWindowStyleMask};

    debug_assert!(
        objc2_foundation::MainThreadMarker::new().is_some(),
        "NSWindow mutation must run on the main thread"
    );

    let obj: &AnyObject = unsafe { &*(ns_window as *const objc2_app_kit::NSWindow).cast() };
    let panel_base = NSPanel::class();
    let mut is_panel: bool = unsafe { objc2::msg_send![obj, isKindOfClass: panel_base] };

    if !is_panel {
        if let Some(panel_cls) = overlay_panel_class() {
            let current_cls = obj.class();
            let same_size = current_cls.instance_size() == panel_cls.instance_size();
            let ivar_matches = match (
                current_cls.instance_variable(c"focusable"),
                panel_cls.instance_variable(c"focusable"),
            ) {
                (Some(old_ivar), Some(new_ivar)) => old_ivar.offset() == new_ivar.offset(),
                _ => false,
            };
            if same_size && ivar_matches {
                // The web view observes its window with KVO, which works by giving
                // the window a hidden subclass. Replacing the class underneath
                // that makes WebKit's later `removeObserver` raise and abort, so
                // take the views out (which ends their observation) for the swap.
                let content = ns_window.contentView();
                let views = content
                    .as_ref()
                    .map(|content| content.subviews().to_vec())
                    .unwrap_or_default();
                for view in &views {
                    view.removeFromSuperview();
                }
                // SAFETY: `NSPanel` adds zero ivars over `NSWindow`, and
                // `MurmurOverlayPanel` matches `TaoWindow`'s exact instance size
                // and `focusable` ivar offset.
                unsafe {
                    AnyObject::set_class(obj, panel_cls);
                }
                if let Some(content) = &content {
                    for view in &views {
                        content.addSubview(view);
                    }
                }
                is_panel = unsafe { objc2::msg_send![obj, isKindOfClass: panel_base] };
            } else {
                tracing::warn!(
                    target: "system",
                    same_size,
                    ivar_matches,
                    "skipping MurmurOverlayPanel class swap due to layout mismatch"
                );
            }
        }
    }

    let current_style = ns_window.styleMask();
    if !current_style.contains(NSWindowStyleMask::NonactivatingPanel) {
        let was_opaque = ns_window.isOpaque();
        let previous_bg = ns_window.backgroundColor();
        ns_window.setStyleMask(current_style | NSWindowStyleMask::NonactivatingPanel);
        ns_window.setOpaque(was_opaque);
        ns_window.setBackgroundColor(Some(&previous_bg));
    }
    // `NSPanel` defaults `hidesOnDeactivate` to `true`; disable it so the
    // overlay and Live Words stay visible while other apps are frontmost.
    ns_window.setHidesOnDeactivate(false);

    if is_panel {
        let panel: &NSPanel = unsafe { &*(ns_window as *const objc2_app_kit::NSWindow).cast() };
        panel.setFloatingPanel(true);
        panel.setWorksWhenModal(true);
        panel.setBecomesKeyOnlyIfNeeded(true);
    }
}

/// Raise `window` to `level` (an `NSWindow` level, e.g. `NSMainMenuWindowLevel
/// + 1 = 25`) and mark it non-activating via the private `_setPreventsActivation:`
/// API, guarded by `respondsToSelector:` for forward compatibility.
///
/// `prevents_activation = true` means clicking the window will not activate
/// the app / steal key focus (used while the transform popover is listening
/// or thinking, and always for the overlay). `false` allows the window to
/// activate normally (used once the popover reaches ready/failed and needs to
/// accept keyboard shortcuts).
///
/// The raw `NSWindow` mutation runs on the main thread — AppKit hard-traps
/// (`EXC_BREAKPOINT`, "Must only be used from the main thread") on off-main
/// window mutation on macOS 26.
#[cfg(target_os = "macos")]
pub(crate) fn set_window_level_and_activation(
    window: &tauri::WebviewWindow,
    level: isize,
    prevents_activation: bool,
) {
    use tauri::Manager;
    let window = window.clone();
    let handle = window.app_handle().clone();
    if let Err(e) = run_on_main_now_or_dispatch(
        &handle,
        "native_window.set_level_and_activation",
        move || {
            apply_window_level_and_activation_on_main(&window, level, prevents_activation);
        },
    ) {
        tracing::warn!(target: "system", "set_window_level_and_activation: run_on_main_thread failed: {}", e);
    }
}

/// Main-thread-only worker holding the raw `objc2` `NSWindow` mutation. MUST run
/// on the main thread; the `debug_assert!` trips loudly in dev if a future
/// caller invokes it off-main instead of going through the dispatcher above.
#[cfg(target_os = "macos")]
fn apply_window_level_and_activation_on_main(
    window: &tauri::WebviewWindow,
    level: isize,
    prevents_activation: bool,
) {
    debug_assert!(
        objc2_foundation::MainThreadMarker::new().is_some(),
        "NSWindow mutation must run on the main thread"
    );
    let raw = window.ns_window();
    if let Ok(ptr) = raw {
        let ns_window: &objc2_app_kit::NSWindow = unsafe { &*(ptr.cast()) };
        ns_window.setLevel(level);
        // Private API — macOSPrivateApi is already enabled in tauri.conf.json.
        // Tested on macOS 15 (Sequoia). Guard with respondsToSelector in case
        // Apple removes this in a future version.
        let sel = objc2::sel!(_setPreventsActivation:);
        let responds: bool = unsafe { objc2::msg_send![ns_window, respondsToSelector: sel] };
        if responds {
            let _: () =
                unsafe { objc2::msg_send![ns_window, _setPreventsActivation: prevents_activation] };
        } else {
            tracing::warn!(target: "system", "_setPreventsActivation: not available on this macOS version");
        }
    }
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn set_window_level_and_activation(
    _window: &tauri::WebviewWindow,
    _level: isize,
    _prevents_activation: bool,
) {
}

/// Give a window that stays ordered in while concealed the same space and
/// Mission Control behaviour as the overlay: a non-activating `NSPanel` on
/// every space and Stage Manager set, stationary, out of the window cycle, and
/// allowed into full-screen spaces. Without `NSPanel` + `NonactivatingPanel`,
/// macOS hides auxiliary windows of a `Regular` activation-policy app over
/// another app's Full-Screen Space. Runs on the main thread.
#[cfg(target_os = "macos")]
pub(crate) fn apply_always_ordered_in_behavior(window: &tauri::WebviewWindow) {
    use tauri::Manager;
    let window = window.clone();
    let handle = window.app_handle().clone();
    if let Err(e) = run_on_main_now_or_dispatch(
        &handle,
        "native_window.set_collection_behavior",
        move || {
            use objc2_app_kit::NSWindowCollectionBehavior as Behavior;
            debug_assert!(objc2_foundation::MainThreadMarker::new().is_some());
            if let Ok(ptr) = window.ns_window() {
                let native: &objc2_app_kit::NSWindow = unsafe { &*ptr.cast() };
                ensure_nonactivating_panel_on_main(native);
                let sanitized =
                    sanitize_overlay_collection_behavior_bits(native.collectionBehavior().0);
                native.setCollectionBehavior(Behavior(sanitized));
                if native.isVisible() {
                    native.orderFrontRegardless();
                }
            }
        },
    ) {
        tracing::warn!(target: "system", "apply_always_ordered_in_behavior: run_on_main_thread failed: {}", e);
    }
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn apply_always_ordered_in_behavior(_window: &tauri::WebviewWindow) {}

/// Reassert non-activating frontmost order for an already-visible overlay or
/// preview panel after a Space transition, without activating Murmur or moving
/// key focus.
#[cfg(target_os = "macos")]
pub(crate) fn order_front_if_visible(window: &tauri::WebviewWindow) {
    use tauri::Manager;
    let window = window.clone();
    let handle = window.app_handle().clone();
    if let Err(e) =
        run_on_main_now_or_dispatch(&handle, "native_window.order_front_if_visible", move || {
            debug_assert!(objc2_foundation::MainThreadMarker::new().is_some());
            if let Ok(ptr) = window.ns_window() {
                let native: &objc2_app_kit::NSWindow = unsafe { &*ptr.cast() };
                if native.isVisible() {
                    native.orderFrontRegardless();
                }
            }
        })
    {
        tracing::warn!(target: "system", "order_front_if_visible: run_on_main_thread failed: {}", e);
    }
}

/// NSMainMenuWindowLevel = 24, so +1 = 25 puts a window just above the menu
/// bar. This is what boring.notch, mew-notch, and Murmur's own overlay use.
pub(crate) const ABOVE_MENU_BAR_LEVEL: isize = 25;

/// A popover frame in logical points: `(x, y, width, height)`.
pub(crate) type PopoverFrame = (f64, f64, f64, f64);

/// True when `applied` already matches `target` to within a sub-point rounding
/// error, so the native setters would only add a no-op WindowServer
/// transaction (the overlay applies the same guard).
pub(crate) fn popover_frame_unchanged(applied: Option<PopoverFrame>, target: PopoverFrame) -> bool {
    const EPSILON: f64 = 0.01;
    applied.is_some_and(|f| {
        (f.0 - target.0).abs() < EPSILON
            && (f.1 - target.1).abs() < EPSILON
            && (f.2 - target.2).abs() < EPSILON
            && (f.3 - target.3).abs() < EPSILON
    })
}

/// True when the window's real frame agrees with what the setters last
/// accepted, to within a point. macOS can move a window that stays ordered in
/// while it is concealed (a display unplugged, a lid sleep and wake), and the
/// cache only knows frames this code set, so `show` checks the real frame
/// before trusting it.
pub(crate) fn actual_frame_matches(applied: PopoverFrame, actual: PopoverFrame) -> bool {
    const TOLERANCE: f64 = 1.0;
    (applied.0 - actual.0).abs() <= TOLERANCE
        && (applied.1 - actual.1).abs() <= TOLERANCE
        && (applied.2 - actual.2).abs() <= TOLERANCE
        && (applied.3 - actual.3).abs() <= TOLERANCE
}

/// What one `show` has to do to the native window, decided from what is
/// already applied. The first show orders the window in and configures it
/// (level, activation, focus, pointer pass-through). The window then stays
/// ordered in between dictations, fully transparent and click-through, like
/// the overlay, so later shows only reveal it: no `orderFront`, no level or
/// focus churn.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct ShowPlan {
    pub set_frame: bool,
    pub order_in: bool,
    pub reveal: bool,
}

pub(crate) fn plan_show(
    ordered_in: bool,
    presented: bool,
    applied: Option<PopoverFrame>,
    target: PopoverFrame,
) -> ShowPlan {
    ShowPlan {
        set_frame: !popover_frame_unchanged(applied, target),
        order_in: !ordered_in,
        reveal: !presented,
    }
}

/// Queue `f` on the main dispatch queue. Tao applies `set_size`,
/// `set_position`, `set_ignore_cursor_events` and `show` as blocks queued on
/// that queue, so work queued here runs behind them in order: a reveal never
/// lands before the frame it belongs to, and a hide never overtakes a show.
#[cfg(target_os = "macos")]
fn queue_on_main_queue(f: impl FnOnce() + Send + 'static) {
    use std::ffi::c_void;
    extern "C" {
        // `dispatch_get_main_queue()` is this symbol's address.
        static _dispatch_main_q: c_void;
        fn dispatch_async_f(
            queue: *const c_void,
            context: *mut c_void,
            work: extern "C" fn(*mut c_void),
        );
    }
    extern "C" fn run(context: *mut c_void) {
        // SAFETY: `context` is the box leaked below and GCD runs each block
        // exactly once.
        let work = unsafe { Box::from_raw(context.cast::<Box<dyn FnOnce() + Send>>()) };
        work();
    }
    let work: Box<Box<dyn FnOnce() + Send>> = Box::new(Box::new(f));
    // SAFETY: `run` takes ownership of the leaked box; the main queue is
    // process-lifetime.
    unsafe {
        dispatch_async_f(
            std::ptr::addr_of!(_dispatch_main_q),
            Box::into_raw(work).cast(),
            run,
        )
    };
}

/// Set the window's alpha on the main queue, behind any queued tao setters.
#[cfg(target_os = "macos")]
fn queue_window_alpha<R: tauri::Runtime>(window: &tauri::WebviewWindow<R>, alpha: f64) {
    let window = window.clone();
    queue_on_main_queue(crate::main_thread_watch::job(
        "native_window.set_alpha",
        move || {
            debug_assert!(objc2_foundation::MainThreadMarker::new().is_some());
            if let Ok(ptr) = window.ns_window() {
                let native: &objc2_app_kit::NSWindow = unsafe { &*ptr.cast() };
                native.setAlphaValue(alpha);
            }
        },
    ));
}

#[cfg(not(target_os = "macos"))]
fn queue_window_alpha<R: tauri::Runtime>(_window: &tauri::WebviewWindow<R>, _alpha: f64) {}

/// Show/hide/reposition transport for the non-activating dictation preview.
/// Geometry stays in `commands/dictation_preview.rs`; native window mutations
/// are dispatched onto the main thread.
///
/// "Hidden" does not order the window out. A WindowServer order-out per
/// dictation was the suspected cost, and the overlay already avoids it by
/// staying ordered in: this window is made transparent and click-through
/// instead (`NSWindow` alpha 0, pointer events ignored).
pub(crate) struct PopoverSpec {
    /// The Tauri window label, e.g. `"dictation-preview"`.
    pub label: &'static str,
    /// Whether the window should let clicks/text-selection pass through to
    /// whatever is underneath instead of capturing them. `true` for a purely
    /// informational overlay (dictation preview); `false` for a popover the
    /// user interacts with. A concealed window is always click-through.
    pub ignore_cursor_events: bool,
    /// The last `show` has not been followed by a `hide`.
    presented: AtomicBool,
    /// `show` has ordered the window in and configured it.
    ordered_in: AtomicBool,
    /// The last frame the native setters accepted.
    applied: Mutex<Option<PopoverFrame>>,
}

impl PopoverSpec {
    pub(crate) const fn new(label: &'static str, ignore_cursor_events: bool) -> Self {
        Self {
            label,
            ignore_cursor_events,
            presented: AtomicBool::new(false),
            ordered_in: AtomicBool::new(false),
            applied: Mutex::new(None),
        }
    }

    fn window<R: tauri::Runtime>(
        &self,
        app: &tauri::AppHandle<R>,
    ) -> Result<tauri::WebviewWindow<R>, String> {
        use tauri::Manager;
        app.get_webview_window(self.label)
            .ok_or_else(|| format!("{} window is unavailable", self.label))
    }

    /// Whether the window is currently meant to be on screen. Unlike
    /// `WebviewWindow::is_visible` this stays accurate while the window is
    /// ordered in but transparent.
    pub(crate) fn is_presented(&self) -> bool {
        self.presented.load(Ordering::SeqCst)
    }

    fn applied_frame(&self) -> Option<PopoverFrame> {
        *self.applied.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn remember_frame(&self, frame: Option<PopoverFrame>) {
        *self.applied.lock().unwrap_or_else(|e| e.into_inner()) = frame;
    }

    /// Forget the cached frame so the next show or reposition applies its frame
    /// again. Called when the display configuration changes: the window may be
    /// somewhere other than where this code last put it.
    pub(crate) fn invalidate_frame(&self) {
        self.remember_frame(None);
    }

    /// Reset all presentation state after the underlying window is destroyed on
    /// idle so a future `ensure_window` + `show` configures the fresh window.
    pub(crate) fn reset_destroyed(&self) {
        self.presented.store(false, Ordering::SeqCst);
        self.ordered_in.store(false, Ordering::SeqCst);
        self.remember_frame(None);
    }

    /// The window's real frame in logical points, or `None` if it cannot be read.
    fn actual_frame(window: &tauri::WebviewWindow) -> Option<PopoverFrame> {
        let scale = window.scale_factor().ok()?;
        let position = window.outer_position().ok()?;
        let size = window.outer_size().ok()?;
        Some((
            f64::from(position.x) / scale,
            f64::from(position.y) / scale,
            f64::from(size.width) / scale,
            f64::from(size.height) / scale,
        ))
    }

    /// Drop the cached frame if the window is no longer where it says.
    fn drop_cache_if_window_moved(&self, window: &tauri::WebviewWindow) {
        let Some(applied) = self.applied_frame() else {
            return;
        };
        if Self::actual_frame(window).is_some_and(|actual| !actual_frame_matches(applied, actual)) {
            self.remember_frame(None);
        }
    }

    /// Resize and reposition `window` to `frame` without touching level,
    /// activation, focus, or visibility. Returns whether the setters ran:
    /// an unchanged frame is skipped.
    fn resize_and_position(
        &self,
        window: &tauri::WebviewWindow,
        frame: PopoverFrame,
    ) -> Result<bool, String> {
        if popover_frame_unchanged(self.applied_frame(), frame) {
            return Ok(false);
        }
        let (x, y, width, height) = frame;
        // Never keep an authoritative old frame after a half-applied pair.
        self.remember_frame(None);
        crate::main_thread_watch::queued_section(
            "window.set_size",
            "applied.window.set_size",
            || window.set_size(tauri::LogicalSize::new(width, height)),
        )
        .map_err(|_| format!("{} window could not be sized", self.label))?;
        crate::main_thread_watch::queued_section(
            "window.set_position",
            "applied.window.set_position",
            || window.set_position(tauri::LogicalPosition::new(x, y)),
        )
        .map_err(|_| format!("{} window could not be positioned", self.label))?;
        self.remember_frame(Some(frame));
        Ok(true)
    }

    /// Resize and reposition to `frame` without touching level, activation,
    /// focus, or visibility. Used by popovers that reposition while already
    /// visible. `Ok(false)` means the frame was already applied.
    pub(crate) fn reposition(
        &self,
        app: &tauri::AppHandle,
        frame: PopoverFrame,
    ) -> Result<bool, String> {
        let window = self.window(app)?;
        self.resize_and_position(&window, frame)
    }

    /// Full show sequence: apply `frame` (skipped when unchanged), then make the
    /// window visible. The first show raises it above the menu bar as
    /// non-activating (see `set_window_level_and_activation`), disables focus,
    /// applies this spec's cursor-event pass-through, and orders it in. Later
    /// shows find it still ordered in and only reveal it.
    pub(crate) fn show(&self, app: &tauri::AppHandle, frame: PopoverFrame) -> Result<(), String> {
        let window = self.window(app)?;
        // Something else ordering the window out (app hide, a display change)
        // sends it back through the full sequence.
        let ordered_in =
            self.ordered_in.load(Ordering::SeqCst) && window.is_visible().unwrap_or(false);
        // A concealed window is still ordered in, so macOS may have moved it
        // since the last show. Trust the cache only if the real frame agrees.
        self.drop_cache_if_window_moved(&window);
        let plan = plan_show(ordered_in, self.is_presented(), self.applied_frame(), frame);
        if plan.set_frame {
            self.resize_and_position(&window, frame)?;
        }
        if plan.order_in {
            // The window will now stay ordered in, so it needs the overlay's
            // space and Mission Control behaviour.
            apply_always_ordered_in_behavior(&window);
            crate::main_thread_watch::section("window.set_level_and_activation", || {
                set_window_level_and_activation(&window, ABOVE_MENU_BAR_LEVEL, true)
            });
            crate::main_thread_watch::section("window.set_focusable", || {
                window.set_focusable(false)
            })
            .map_err(|_| format!("{} focus mode could not be set", self.label))?;
            crate::main_thread_watch::queued_section(
                "window.set_ignore_cursor_events",
                "applied.window.set_ignore_cursor_events",
                || window.set_ignore_cursor_events(self.ignore_cursor_events),
            )
            .map_err(|_| format!("{} pointer events could not be set", self.label))?;
            crate::main_thread_watch::section("window.show", || window.show())
                .map_err(|_| format!("{} window could not be shown", self.label))?;
            self.ordered_in.store(true, Ordering::SeqCst);
        } else if plan.reveal && !self.ignore_cursor_events {
            // A concealed window is always click-through; restore this spec's
            // pointer behaviour with the reveal.
            crate::main_thread_watch::queued_section(
                "window.set_ignore_cursor_events",
                "applied.window.set_ignore_cursor_events",
                || window.set_ignore_cursor_events(false),
            )
            .map_err(|_| format!("{} pointer events could not be set", self.label))?;
        }
        if plan.reveal {
            queue_window_alpha(&window, 1.0);
        }
        self.presented.store(true, Ordering::SeqCst);
        Ok(())
    }

    /// Conceal the window if it was shown: fully transparent and click-through,
    /// still ordered in. Missing or never-shown windows are not an error: both
    /// callers treat "already gone" as already hidden.
    pub(crate) fn hide<R: tauri::Runtime>(&self, app: &tauri::AppHandle<R>) -> Result<(), String> {
        use tauri::Manager;
        self.presented.store(false, Ordering::SeqCst);
        if !self.ordered_in.load(Ordering::SeqCst) {
            return Ok(());
        }
        let Some(window) = app.get_webview_window(self.label) else {
            return Ok(());
        };
        crate::main_thread_watch::section("window.conceal", || {
            if !self.ignore_cursor_events {
                crate::main_thread_watch::queued_section(
                    "window.set_ignore_cursor_events",
                    "applied.window.set_ignore_cursor_events",
                    || window.set_ignore_cursor_events(true),
                )
                .map_err(|_| format!("{} pointer events could not be set", self.label))?;
            }
            queue_window_alpha(&window, 0.0);
            Ok(())
        })
    }

    /// Set the window's size without positioning, level, or visibility
    /// changes — used once at startup so the window has a sane size before
    /// its first `show`. Errors are ignored, matching prior behavior: an
    /// initial-size failure is not worth surfacing since `show` sizes again.
    pub(crate) fn apply_initial_size<R: tauri::Runtime>(
        &self,
        app: &tauri::AppHandle<R>,
        width: f64,
        height: f64,
    ) {
        use tauri::Manager;
        if let Some(window) = app.get_webview_window(self.label) {
            let _ = crate::main_thread_watch::queued_section(
                "window.set_size",
                "applied.window.set_size",
                || window.set_size(tauri::LogicalSize::new(width, height)),
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const FRAME: PopoverFrame = (300.0, 43.0, 460.0, 104.0);

    #[test]
    fn the_first_show_orders_the_window_in_and_applies_its_frame() {
        let plan = plan_show(false, false, None, FRAME);
        assert_eq!(
            plan,
            ShowPlan {
                set_frame: true,
                order_in: true,
                reveal: true
            }
        );
    }

    #[test]
    fn later_shows_only_reveal_the_window_that_is_still_ordered_in() {
        // Hidden between dictations (ordered in, transparent), same frame.
        let plan = plan_show(true, false, Some(FRAME), FRAME);
        assert_eq!(
            plan,
            ShowPlan {
                set_frame: false,
                order_in: false,
                reveal: true
            }
        );
    }

    #[test]
    fn a_show_with_a_new_frame_applies_it_before_the_reveal() {
        let moved = (300.0, 61.0, 460.0, 104.0);
        let plan = plan_show(true, false, Some(FRAME), moved);
        assert!(plan.set_frame && !plan.order_in && plan.reveal);
    }

    #[test]
    fn showing_an_already_presented_window_is_a_pure_reposition() {
        let plan = plan_show(true, true, Some(FRAME), FRAME);
        assert_eq!(
            plan,
            ShowPlan {
                set_frame: false,
                order_in: false,
                reveal: false
            }
        );
    }

    #[test]
    fn a_display_change_invalidates_the_cached_frame() {
        let spec = PopoverSpec::new("test", true);
        spec.remember_frame(Some(FRAME));
        assert!(!plan_show(true, false, spec.applied_frame(), FRAME).set_frame);
        spec.invalidate_frame();
        assert_eq!(spec.applied_frame(), None);
        assert!(plan_show(true, false, spec.applied_frame(), FRAME).set_frame);
    }

    #[test]
    fn a_window_macos_moved_is_not_trusted_to_be_where_it_was_put() {
        // Same size, different display: the cache says FRAME but the window sits
        // 1440 points to the left.
        let moved = (FRAME.0 - 1440.0, FRAME.1, FRAME.2, FRAME.3);
        assert!(!actual_frame_matches(FRAME, moved));
        // Sub-point rounding from the physical/logical round trip is fine.
        let rounded = (FRAME.0 + 0.5, FRAME.1 - 0.5, FRAME.2, FRAME.3 + 0.5);
        assert!(actual_frame_matches(FRAME, rounded));
        // A resize alone counts too.
        assert!(!actual_frame_matches(
            FRAME,
            (FRAME.0, FRAME.1, FRAME.2 + 40.0, FRAME.3)
        ));
    }

    #[test]
    fn a_window_ordered_out_behind_our_back_is_ordered_in_again() {
        let plan = plan_show(false, true, Some(FRAME), FRAME);
        assert!(plan.order_in && !plan.reveal && !plan.set_frame);
    }

    #[test]
    fn frames_within_a_sub_point_rounding_error_are_unchanged() {
        assert!(!popover_frame_unchanged(None, FRAME));
        assert!(popover_frame_unchanged(Some(FRAME), FRAME));
        assert!(popover_frame_unchanged(
            Some(FRAME),
            (300.004, 43.0, 460.0, 103.996)
        ));
        assert!(!popover_frame_unchanged(
            Some(FRAME),
            (300.0, 43.0, 460.0, 100.0)
        ));
        assert!(!popover_frame_unchanged(
            Some(FRAME),
            (301.0, 43.0, 460.0, 104.0)
        ));
    }

    #[test]
    fn presentation_state_starts_hidden_and_not_ordered_in() {
        let spec = PopoverSpec::new("test", true);
        assert!(!spec.is_presented());
        assert_eq!(spec.applied_frame(), None);
        spec.remember_frame(Some(FRAME));
        assert_eq!(spec.applied_frame(), Some(FRAME));
    }

    #[test]
    fn overlay_collection_behavior_clears_conflicts_and_sets_fullscreen_auxiliary_flags() {
        let conflicting = OVERLAY_COLLECTION_BEHAVIOR_CLEAR_MASK;
        let sanitized = sanitize_overlay_collection_behavior_bits(conflicting);
        assert_eq!(sanitized & OVERLAY_COLLECTION_BEHAVIOR_CLEAR_MASK, 0);
        assert_eq!(
            sanitized & OVERLAY_COLLECTION_BEHAVIOR_SET_MASK,
            OVERLAY_COLLECTION_BEHAVIOR_SET_MASK
        );
        // Preserves unrelated future bits outside both masks.
        let extra = 1usize << 24;
        assert_eq!(
            sanitize_overlay_collection_behavior_bits(conflicting | extra),
            OVERLAY_COLLECTION_BEHAVIOR_SET_MASK | extra
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn overlay_collection_behavior_masks_match_appkit_constants() {
        use objc2_app_kit::NSWindowCollectionBehavior as B;
        let clear = B::MoveToActiveSpace
            | B::Managed
            | B::Transient
            | B::ParticipatesInCycle
            | B::FullScreenPrimary
            | B::FullScreenNone
            | B::FullScreenAllowsTiling
            | B::FullScreenDisallowsTiling
            | B::Primary
            | B::Auxiliary;
        let set = B::CanJoinAllSpaces
            | B::Stationary
            | B::IgnoresCycle
            | B::FullScreenAuxiliary
            | B::CanJoinAllApplications;
        assert_eq!(OVERLAY_COLLECTION_BEHAVIOR_CLEAR_MASK, clear.0);
        assert_eq!(OVERLAY_COLLECTION_BEHAVIOR_SET_MASK, set.0);
        assert_eq!(clear.0 & set.0, 0);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn murmur_overlay_panel_matches_nspanel_layout() {
        use objc2::ClassType;
        use objc2_app_kit::{NSPanel, NSWindow};
        assert_eq!(
            NSPanel::class().instance_size(),
            NSWindow::class().instance_size()
        );
        let cls = overlay_panel_class().expect("MurmurOverlayPanel should register");
        assert!(cls.instance_variable(c"focusable").is_some());
    }
}
