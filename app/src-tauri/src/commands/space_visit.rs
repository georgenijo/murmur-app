//! Frees the `main` window's graphics when it hibernates on an inactive Space.
//!
//! The window server keeps a window's last composited frame until it composites
//! the window again, which never happens while the window's Space is inactive.
//! So collapsing the webview there frees nothing (~75 MB of Retina tiles) until
//! the user returns. A brief visit to the Space on show, fully transparent and
//! ignoring the mouse, gets the collapsed frame composited; the window then
//! goes home. A plain move keeps its place in the home Space's window order.
//!
//! The Space calls are private, so they are looked up at runtime: if one is
//! missing the visit is skipped and the memory waits for the user's return.

use std::ffi::{c_int, c_void, CStr};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2_app_kit::NSWindow;
use objc2_foundation::{ns_string, NSArray, NSNumber, NSString};
use tauri::Manager;

/// Long enough for the React unmount and the `1x1` layer tree to be committed.
const COMMIT_DELAY: Duration = Duration::from_millis(700);
/// 50 ms was already enough in testing.
const VISIT: Duration = Duration::from_millis(150);

type SpaceId = u64;

/// `CGSCopySpacesForWindows` mask for every kind of Space.
const ALL_SPACES: c_int = 7;

type ConnectionFn = unsafe extern "C" fn() -> c_int;
type CopyDisplaySpacesFn = unsafe extern "C" fn(c_int) -> *mut c_void;
type CopySpacesFn = unsafe extern "C" fn(c_int, c_int, *const c_void) -> *mut c_void;
type MoveWindowsFn = unsafe extern "C" fn(c_int, *const c_void, SpaceId);

struct SpaceApi {
    connection: ConnectionFn,
    copy_display_spaces: CopyDisplaySpacesFn,
    copy_spaces: CopySpacesFn,
    move_windows: MoveWindowsFn,
}

fn api() -> Option<&'static SpaceApi> {
    static API: OnceLock<Option<SpaceApi>> = OnceLock::new();
    fn symbol(name: &CStr) -> Option<*mut c_void> {
        // SAFETY: a lookup by NUL-terminated name in the images already loaded.
        let found = unsafe { libc::dlsym(libc::RTLD_DEFAULT, name.as_ptr()) };
        (!found.is_null()).then_some(found)
    }
    API.get_or_init(|| {
        // SAFETY: the signatures match the window server's exported functions.
        unsafe {
            Some(SpaceApi {
                connection: std::mem::transmute::<*mut c_void, ConnectionFn>(symbol(
                    c"CGSMainConnectionID",
                )?),
                copy_display_spaces: std::mem::transmute::<*mut c_void, CopyDisplaySpacesFn>(
                    symbol(c"CGSCopyManagedDisplaySpaces")?,
                ),
                copy_spaces: std::mem::transmute::<*mut c_void, CopySpacesFn>(symbol(
                    c"CGSCopySpacesForWindows",
                )?),
                move_windows: std::mem::transmute::<*mut c_void, MoveWindowsFn>(symbol(
                    c"CGSMoveWindowsToManagedSpace",
                )?),
            })
        }
    })
    .as_ref()
}

fn window_list(window: &NSWindow) -> Retained<NSArray<NSNumber>> {
    NSArray::from_retained_slice(&[NSNumber::new_isize(window.windowNumber())])
}

fn spaces_of(api: &SpaceApi, window: &NSWindow) -> Vec<SpaceId> {
    let list = window_list(window);
    // SAFETY: `NSArray` is toll-free bridged to `CFArray`, and a Copy function
    // returns an owned array of numbers (or null).
    unsafe {
        let raw = (api.copy_spaces)(
            (api.connection)(),
            ALL_SPACES,
            Retained::as_ptr(&list).cast(),
        );
        Retained::from_raw(raw.cast::<NSArray<NSNumber>>())
            .map(|spaces| spaces.iter().map(|id| id.as_u64()).collect())
            .unwrap_or_default()
    }
}

fn move_to(api: &SpaceApi, window: &NSWindow, space: SpaceId) {
    let list = window_list(window);
    // SAFETY: as in `spaces_of`; the window belongs to this process.
    unsafe { (api.move_windows)((api.connection)(), Retained::as_ptr(&list).cast(), space) };
}

/// One display's Spaces and the one it is showing.
#[derive(Debug, PartialEq)]
struct DisplaySpaces {
    current: SpaceId,
    all: Vec<SpaceId>,
}

fn display_spaces(api: &SpaceApi) -> Vec<DisplaySpaces> {
    fn id(value: &AnyObject) -> Option<SpaceId> {
        value.downcast_ref::<NSNumber>().map(NSNumber::as_u64)
    }
    fn column(displays: &NSArray<AnyObject>, path: &NSString) -> Vec<Retained<AnyObject>> {
        // SAFETY: KVC over plist values; a missing key becomes `NSNull`.
        let values: Option<Retained<NSArray<AnyObject>>> =
            unsafe { objc2::msg_send![displays, valueForKeyPath: path] };
        values.map(|values| values.to_vec()).unwrap_or_default()
    }
    // SAFETY: a Copy function returning an owned array of dictionaries (or null).
    let displays = unsafe {
        Retained::from_raw(
            (api.copy_display_spaces)((api.connection)()).cast::<NSArray<AnyObject>>(),
        )
    };
    let Some(displays) = displays else {
        return Vec::new();
    };
    let current = column(&displays, ns_string!("Current Space.ManagedSpaceID"));
    let all = column(&displays, ns_string!("Spaces.ManagedSpaceID"));
    current
        .iter()
        .zip(&all)
        .filter_map(|(current, all)| {
            Some(DisplaySpaces {
                current: id(current)?,
                all: all
                    .downcast_ref::<NSArray>()?
                    .iter()
                    .filter_map(|space| id(&space))
                    .collect(),
            })
        })
        .collect()
}

/// Where to go and where to return, when a visit would help: the window sits on
/// exactly one Space and its own display is showing a different one. Each
/// display has its own current Space, so the window never changes display.
fn plan_visit(window_spaces: &[SpaceId], displays: &[DisplaySpaces]) -> Option<(SpaceId, SpaceId)> {
    let [home] = window_spaces else { return None };
    let display = displays.iter().find(|display| display.all.contains(home))?;
    (display.current != *home).then_some((display.current, *home))
}

/// Home Space of the visit in progress.
static VISITING: Mutex<Option<SpaceId>> = Mutex::new(None);

fn visiting() -> std::sync::MutexGuard<'static, Option<SpaceId>> {
    VISITING
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// True while `main` is away from its Space, when occlusion changes are ours.
pub(crate) fn in_progress() -> bool {
    visiting().is_some()
}

/// Visit the Space on show once the collapsed frame has been committed, provided
/// `still_hibernated` holds at that point.
pub(crate) fn schedule(
    handle: tauri::AppHandle,
    still_hibernated: impl Fn() -> bool + Send + 'static,
) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(COMMIT_DELAY).await;
        let main_handle = handle.clone();
        let _ = handle.run_on_main_thread(crate::main_thread_watch::job(
            "space_visit.begin",
            move || {
                if still_hibernated() {
                    begin(&main_handle);
                }
            },
        ));
        tokio::time::sleep(VISIT).await;
        let main_handle = handle.clone();
        let _ = handle.run_on_main_thread(crate::main_thread_watch::job(
            "space_visit.end",
            move || end(&main_handle),
        ));
    });
}

fn with_main_window(handle: &tauri::AppHandle, f: impl FnOnce(&NSWindow)) {
    let Some(window) = handle.get_webview_window("main") else {
        return;
    };
    if let Ok(ptr) = window.ns_window() {
        // SAFETY: callers run on the main thread with the live `main` window.
        f(unsafe { &*(ptr.cast::<NSWindow>()) });
    }
}

fn begin(handle: &tauri::AppHandle) {
    let Some(api) = api() else { return };
    with_main_window(handle, |window| {
        if !window.isVisible() || window.isMiniaturized() || in_progress() {
            return;
        }
        let Some((shown, home)) = plan_visit(&spaces_of(api, window), &display_spaces(api)) else {
            return;
        };
        *visiting() = Some(home);
        window.setAlphaValue(0.0);
        window.setIgnoresMouseEvents(true);
        move_to(api, window, shown);
    });
}

/// Send `main` home if it is visiting. Every path that reveals the window calls
/// this first, so a reveal never lands on the wrong Space.
pub(crate) fn end(handle: &tauri::AppHandle) {
    let Some(home) = visiting().take() else {
        return;
    };
    let Some(api) = api() else { return };
    with_main_window(handle, |window| {
        move_to(api, window, home);
        if spaces_of(api, window) != [home] {
            move_to(api, window, home);
            if spaces_of(api, window) != [home] {
                tracing::warn!(target: "system", "main window did not return to its Space");
            }
        }
        window.setIgnoresMouseEvents(false);
        window.setAlphaValue(1.0);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn visits_only_from_one_space_its_own_display_is_not_showing() {
        let displays = [
            DisplaySpaces {
                current: 7,
                all: vec![3, 7],
            },
            DisplaySpaces {
                current: 20,
                all: vec![20, 21],
            },
        ];
        assert_eq!(plan_visit(&[3], &displays), Some((7, 3)));
        assert_eq!(
            plan_visit(&[21], &displays),
            Some((20, 21)),
            "second display"
        );
        assert_eq!(plan_visit(&[7], &displays), None, "covered, but on show");
        assert_eq!(
            plan_visit(&[20], &displays),
            None,
            "on show on the second display"
        );
        assert_eq!(plan_visit(&[3, 7], &displays), None, "on several Spaces");
        assert_eq!(plan_visit(&[], &displays), None, "ordered out");
        assert_eq!(plan_visit(&[99], &displays), None, "unknown Space");
    }

    #[test]
    fn this_macos_exports_the_space_calls() {
        assert!(api().is_some());
    }
}
