//! After a paste, look at that one text field for up to a minute to see which
//! pasted words the user corrects. Opt-in (`learnFromEdits`).
//!
//! It asks Accessibility for the field's text; it never sees key presses. Only
//! the pasted part is kept in memory, and only word swaps reach the disk (see
//! `learned_edits`). Password fields and secure input are never read.

use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use tauri::{Emitter, Manager};

use crate::learned_edits::{self, Place};
use crate::{MutexExt, State};

const FIND_DELAYS_MS: [u64; 4] = [300, 400, 800, 1_500];
const LOOK_EVERY: Duration = Duration::from_secs(1);
const LOOKS: usize = 60;
const MAX_FIELD_CHARS: usize = 20_000;

static NEWEST: AtomicU64 = AtomicU64::new(0);

pub(crate) struct Pasted {
    pub(crate) recording_id: u64,
    pub(crate) process_id: i32,
    /// What the engine heard, before any correction.
    pub(crate) raw: String,
    pub(crate) text: String,
}

/// The pasted text as it changes in its field.
struct Follow {
    place: Place,
    pasted: String,
    last: String,
    /// The last text seen in two looks in a row, so a half-typed word or a
    /// field being cleared does not count.
    settled: String,
}

impl Follow {
    fn start(value: &str, text: &str) -> Option<Self> {
        let (place, pasted) = learned_edits::locate(value, text)?;
        Some(Self {
            place,
            last: pasted.clone(),
            settled: pasted.clone(),
            pasted,
        })
    }

    /// Returns false once the text is gone.
    fn see(&mut self, value: &str) -> bool {
        let Some(now) = learned_edits::current(value, &self.place) else {
            return false;
        };
        if now == self.last {
            if self.settled != now {
                self.settled = now.to_string();
            }
        } else {
            self.last = now.to_string();
        }
        true
    }
}

fn enabled(app: &tauri::AppHandle) -> bool {
    app.state::<State>()
        .app_state
        .dictation
        .lock_or_recover()
        .learn_from_edits
}

/// Start following one paste. A newer dictation ends the previous one.
pub(crate) fn follow(app: &tauri::AppHandle, pasted: Pasted) {
    let turn = NEWEST.fetch_add(1, Ordering::SeqCst) + 1;
    let app = app.clone();
    tauri::async_runtime::spawn(async move { run(app, pasted, turn).await });
}

/// Read the field until the text is gone, time is up or `allowed` says stop.
async fn observe(pasted: &Pasted, allowed: impl Fn() -> bool) -> Option<Follow> {
    let mut found = None;
    for delay in FIND_DELAYS_MS {
        tokio::time::sleep(Duration::from_millis(delay)).await;
        if !allowed() {
            return None;
        }
        let process_id = pasted.process_id;
        let read = tokio::task::spawn_blocking(move || {
            let field = field::focused(process_id)?;
            let value = field.text()?;
            Some((field, value))
        });
        let Ok(Some((field, value))) = read.await else {
            continue;
        };
        if let Some(follow) = Follow::start(&value, &pasted.text) {
            found = Some((field, follow));
            break;
        }
    }
    let (mut field, mut follow) = found?;
    for _ in 0..LOOKS {
        tokio::time::sleep(LOOK_EVERY).await;
        if !allowed() {
            break;
        }
        let read = tokio::task::spawn_blocking(move || {
            let value = field.text();
            (field, value)
        });
        let Ok((returned, Some(value))) = read.await else {
            break;
        };
        field = returned;
        if !follow.see(&value) {
            break;
        }
    }
    Some(follow)
}

async fn run(app: tauri::AppHandle, pasted: Pasted, turn: u64) {
    let allowed = || {
        NEWEST.load(Ordering::SeqCst) == turn
            && enabled(&app)
            && !crate::kept_recordings::secure_input_active()
    };
    let Some(follow) = observe(&pasted, allowed).await else {
        return;
    };
    let Ok(data) = app.path().app_data_dir() else {
        return;
    };
    let worker = app.clone();
    let recorded = tokio::task::spawn_blocking(move || {
        learned_edits::record(
            &learned_edits::path(&data),
            &pasted.raw,
            &follow.pasted,
            &follow.settled,
            crate::kept_recordings::now_ms(),
            || enabled(&worker),
        )
    })
    .await;
    match recorded {
        Ok(Ok(true)) => {
            let _ = app.emit_to("main", "learned-spellings-ready", ());
        }
        Ok(Err(error)) => {
            tracing::warn!(target: "pipeline", recording_id = pasted.recording_id, "{error}");
        }
        _ => {}
    }
}

#[cfg(target_os = "macos")]
mod field {
    use core_foundation::base::{CFType, CFTypeRef, TCFType};
    use core_foundation::number::CFNumber;
    use core_foundation::string::CFString;

    use super::MAX_FIELD_CHARS;

    const TIMEOUT_SECONDS: f32 = 0.05;
    const TEXT_ROLES: [&str; 4] = ["AXTextField", "AXTextArea", "AXComboBox", "AXSearchField"];

    #[link(name = "ApplicationServices", kind = "framework")]
    unsafe extern "C" {
        fn AXUIElementCreateApplication(pid: i32) -> CFTypeRef;
        fn AXUIElementCopyAttributeValue(
            element: CFTypeRef,
            attribute: CFTypeRef,
            value: *mut CFTypeRef,
        ) -> i32;
        fn AXUIElementSetMessagingTimeout(element: CFTypeRef, timeout: f32) -> i32;
    }

    /// One text field. Accessibility elements are immutable references that any
    /// thread may query; only one worker uses this at a time.
    pub(super) struct Field(CFType);
    unsafe impl Send for Field {}

    fn attribute(element: &CFType, name: &'static str) -> Option<CFType> {
        let name = CFString::from_static_string(name);
        let mut value: CFTypeRef = std::ptr::null();
        // SAFETY: both references are live, and a non-null result follows the
        // Copy rule, so this wrapper owns it.
        unsafe {
            let status = AXUIElementCopyAttributeValue(
                element.as_CFTypeRef(),
                name.as_CFTypeRef(),
                &mut value,
            );
            let value = (!value.is_null()).then(|| CFType::wrap_under_create_rule(value))?;
            (status == 0).then_some(value)
        }
    }

    fn string(element: &CFType, name: &'static str) -> Option<String> {
        Some(
            attribute(element, name)?
                .downcast::<CFString>()?
                .to_string(),
        )
    }

    fn limit_wait(element: &CFType) -> Option<()> {
        // SAFETY: the element is live for the call.
        let status =
            unsafe { AXUIElementSetMessagingTimeout(element.as_CFTypeRef(), TIMEOUT_SECONDS) };
        (status == 0).then_some(())
    }

    /// The focused text field of one app, unless it hides what is typed.
    pub(super) fn focused(process_id: i32) -> Option<Field> {
        // SAFETY: Create rule; null is checked before wrapping.
        let app = unsafe {
            let app = AXUIElementCreateApplication(process_id);
            (!app.is_null()).then(|| CFType::wrap_under_create_rule(app))?
        };
        limit_wait(&app)?;
        let field = attribute(&app, "AXFocusedUIElement")?;
        limit_wait(&field)?;
        let role = string(&field, "AXRole")?;
        (TEXT_ROLES.contains(&role.as_str())).then_some(Field(field))
    }

    impl Field {
        pub(super) fn text(&self) -> Option<String> {
            // Asked every time: a web page can turn a field into a password one.
            if string(&self.0, "AXSubrole").is_some_and(|role| role == "AXSecureTextField") {
                return None;
            }
            // Terminals and long documents are not worth copying every second.
            let count = attribute(&self.0, "AXNumberOfCharacters")
                .and_then(|count| count.downcast::<CFNumber>()?.to_i64());
            if count.is_some_and(|count| count > MAX_FIELD_CHARS as i64) {
                return None;
            }
            let value = attribute(&self.0, "AXValue")?.downcast::<CFString>()?;
            (value.char_len() <= MAX_FIELD_CHARS as isize).then(|| value.to_string())
        }
    }
}

#[cfg(not(target_os = "macos"))]
mod field {
    pub(super) struct Field;

    pub(super) fn focused(_process_id: i32) -> Option<Field> {
        None
    }

    impl Field {
        pub(super) fn text(&self) -> Option<String> {
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{observe, Follow, Pasted};

    #[test]
    fn a_half_typed_word_does_not_count_but_a_settled_one_does() {
        let mut follow = Follow::start("Hi. Open Murmer now", "Open Murmer now").unwrap();
        assert!(follow.see("Hi. Open Mur now"));
        assert!(follow.see("Hi. Open Murmur now"));
        assert_eq!(follow.settled, "Open Murmer now");
        assert!(follow.see("Hi. Open Murmur now"));
        assert_eq!(follow.settled, "Open Murmur now");
        // Sent: the field is empty again and the last settled text stands.
        assert!(!follow.see(""));
        assert_eq!(follow.settled, "Open Murmur now");
        assert_eq!(follow.pasted, "Open Murmer now");
    }

    #[test]
    fn a_field_without_the_paste_is_not_followed() {
        assert!(Follow::start("something private", "Open Murmer now").is_none());
    }

    /// Needs Accessibility and an app whose focused text field holds
    /// "Please open Murmer for the meeting". Correct the word while it runs.
    #[tokio::test]
    #[ignore = "reads a real text field; set MURMUR_EDIT_WATCH_PID"]
    async fn a_correction_in_a_real_text_field_is_seen() {
        let process_id = std::env::var("MURMUR_EDIT_WATCH_PID").unwrap();
        let text = "Please open Murmer for the meeting".to_string();
        let pasted = Pasted {
            recording_id: 1,
            process_id: process_id.parse().unwrap(),
            raw: text.clone(),
            text,
        };
        let stop = std::time::Instant::now() + std::time::Duration::from_secs(12);
        let follow = observe(&pasted, || std::time::Instant::now() < stop).await;
        let follow = follow.expect("the paste was found");
        let swaps = crate::learned_edits::swaps(&follow.pasted, &follow.settled);
        assert_eq!(swaps.len(), 1);
        assert_eq!(swaps[0].written, "Murmur");
    }
}
