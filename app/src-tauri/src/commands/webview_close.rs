//! Closing a web view so its WebContent process really exits.
//!
//! wry 0.55 deliberately leaks a retain on every `WKWebView` it drops
//! (`InnerWebView::drop`). After `WebviewWindow::destroy` the Live Words page and
//! its WebContent process (about 18 MB) then stay until Murmur quits, once per
//! idle teardown. `-[WKWebView _close]` ends the page, and WebKit then ends the
//! process. A window the user closes (Diagnostics) already frees its process.

/// Close `window`'s web view. Call right before the window is destroyed; the
/// page is unusable afterwards. When the guard or WebKit's private selector is
/// missing this does nothing, and the window is destroyed the way wry does it.
#[cfg(target_os = "macos")]
pub(crate) fn close_before_destroy<R: tauri::Runtime>(window: &tauri::WebviewWindow<R>) {
    use objc2::runtime::AnyObject;
    use objc2::{msg_send, sel};

    if !guard_scheme_tasks() {
        return;
    }
    // Dispatched to the main thread, or run inline when already on it. The
    // destroy that follows is queued behind it, so the order holds either way.
    let _ = window.with_webview(|webview| {
        let web_view: *mut AnyObject = webview.inner().cast();
        if web_view.is_null() {
            return;
        }
        // SAFETY: `with_webview` runs on the main thread with the window's live
        // `WKWebView`, and the selector is checked before it is sent.
        unsafe {
            if msg_send![web_view, respondsToSelector: sel!(_close)] {
                let _: () = msg_send![web_view, _close];
            }
        }
    });
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn close_before_destroy<R: tauri::Runtime>(_window: &tauri::WebviewWindow<R>) {}

/// Install the guard in `macos/SchemeTaskGuard.m` once. `false` means WebKit's
/// task class changed shape, and closing a page with a command in flight could
/// abort the app.
#[cfg(target_os = "macos")]
fn guard_scheme_tasks() -> bool {
    static INSTALLED: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *INSTALLED.get_or_init(|| {
        let installed = guard_class(c"WKURLSchemeTaskImpl");
        if !installed {
            tracing::warn!(target: "system", "web view close guard unavailable; closed windows keep their web process");
        }
        installed
    })
}

#[cfg(target_os = "macos")]
fn guard_class(name: &std::ffi::CStr) -> bool {
    extern "C" {
        fn murmur_guard_scheme_task_class(
            class_name: *const std::ffi::c_char,
        ) -> objc2::runtime::Bool;
    }
    // SAFETY: `name` is a valid C string for the call's duration; the function
    // only reads it to look the class up.
    unsafe { murmur_guard_scheme_task_class(name.as_ptr()) }.as_bool()
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;
    use objc2::runtime::{AnyClass, AnyObject, ClassBuilder, Imp, NSObject, Sel};
    use objc2::{msg_send, sel, ClassType};

    /// A stand-in for a stopped scheme task: every one-argument answer raises,
    /// because it is `-[NSObject doesNotRecognizeSelector:]`.
    fn raising_task_class() -> &'static AnyClass {
        extern "C-unwind" fn finish(_this: &AnyObject, _cmd: Sel) {}
        let raises: Imp = NSObject::class()
            .instance_method(sel!(doesNotRecognizeSelector:))
            .expect("NSObject method")
            .implementation();
        // SAFETY: both take one pointer-sized argument and return nothing.
        let raises: extern "C-unwind" fn(&AnyObject, Sel, Sel) =
            unsafe { std::mem::transmute(raises) };
        let mut builder =
            ClassBuilder::new(c"MurmurRaisingSchemeTask", NSObject::class()).expect("unused name");
        // SAFETY: the implementations match the selectors' argument counts.
        unsafe {
            builder.add_method(
                sel!(didReceiveResponse:),
                raises as extern "C-unwind" fn(_, _, _),
            );
            builder.add_method(
                sel!(didReceiveData:),
                raises as extern "C-unwind" fn(_, _, _),
            );
            builder.add_method(
                sel!(didFailWithError:),
                raises as extern "C-unwind" fn(_, _, _),
            );
            builder.add_method(sel!(didFinish), finish as extern "C-unwind" fn(_, _));
        }
        builder.register()
    }

    #[test]
    fn an_answer_to_a_stopped_task_does_not_raise() {
        let class = raising_task_class();
        assert!(guard_class(c"MurmurRaisingSchemeTask"));
        // Unguarded, each of these raises and the test process aborts.
        unsafe {
            let task: *mut AnyObject = msg_send![class, new];
            let _: () = msg_send![task, didReceiveResponse: sel!(description)];
            let _: () = msg_send![task, didReceiveData: sel!(description)];
            let _: () = msg_send![task, didFailWithError: sel!(description)];
            let _: () = msg_send![task, didFinish];
            let _: () = msg_send![task, release];
        }
    }

    #[test]
    fn webkits_task_class_has_the_expected_shape() {
        assert!(guard_scheme_tasks());
        assert!(!guard_class(c"NSObject"));
        assert!(!guard_class(c"MurmurNoSuchClass"));
    }
}
