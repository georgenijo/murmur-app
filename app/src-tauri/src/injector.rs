use crate::performance_metrics::{delivery as dt, MeasurementV1 as M};
pub(crate) mod authority;
use crate::insertion_spacing::{CaretContext, InsertionPolicy, SpacingPolicy};
use arboard::Clipboard;
use authority::{AttemptStop, PasteAttempt, PostDecision};
#[cfg(target_os = "macos")]
use objc2::rc::autoreleasepool;
use std::time::Instant;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ClipboardOnlyReason {
    AutoPasteDisabled,
    AccessibilityDenied,
    TargetChanged,
    FocusNotEditable,
    ClipboardChanged,
    PasteFailed,
    SmartTargetUnavailable,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum InjectionOutcome {
    NoText,
    ClipboardOnly(ClipboardOnlyReason),
    AutoPasted,
    Stopped(AttemptStop),
}

impl InjectionOutcome {
    /// Bounded, content-free code for diagnostics.
    pub(crate) fn code(self) -> &'static str {
        match self {
            Self::NoText => "no_text",
            Self::Stopped(reason) => reason.code(),
            Self::AutoPasted => "auto_pasted",
            Self::ClipboardOnly(reason) => match reason {
                ClipboardOnlyReason::AutoPasteDisabled => "clipboard_only_auto_paste_disabled",
                ClipboardOnlyReason::AccessibilityDenied => "clipboard_only_accessibility_denied",
                ClipboardOnlyReason::TargetChanged => "clipboard_only_target_changed",
                ClipboardOnlyReason::FocusNotEditable => "clipboard_only_focus_not_editable",
                ClipboardOnlyReason::ClipboardChanged => "clipboard_only_clipboard_changed",
                ClipboardOnlyReason::PasteFailed => "clipboard_only_paste_failed",
                ClipboardOnlyReason::SmartTargetUnavailable => {
                    "clipboard_only_smart_target_unavailable"
                }
            },
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct InjectionResult {
    pub outcome: InjectionOutcome,
    pub verification: Option<crate::frontmost::VerificationEvidence>,
}

#[derive(Debug)]
enum InjectionError {
    ClipboardWrite(String),
    Stopped(AttemptStop),
}

impl From<String> for InjectionError {
    fn from(error: String) -> Self {
        Self::ClipboardWrite(error)
    }
}

fn resolved_injection(
    result: Result<InjectionResult, InjectionError>,
) -> Result<InjectionResult, String> {
    match result {
        Err(InjectionError::Stopped(reason)) => Ok(InjectionResult {
            outcome: InjectionOutcome::Stopped(reason),
            verification: None,
        }),
        Err(InjectionError::ClipboardWrite(error)) => Err(error),
        Ok(result) => Ok(result),
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct PasteboardChangeToken(i64);

enum FirstPastePreflight {
    Ready {
        verification: crate::frontmost::VerificationEvidence,
        pasteboard_change: PasteboardChangeToken,
    },
    Refused {
        reason: ClipboardOnlyReason,
        verification: crate::frontmost::VerificationEvidence,
    },
}

/// Which clipboard write the preflight is making. Only the write that precedes
/// the key post may carry the insertion separator; a refusal leaves the bare
/// transcript for the user to paste wherever they choose.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ClipboardWrite {
    Refusal,
    Paste,
}

/// The clipboard text for one preflight write: the joined text (leading space,
/// lowercased continuation) only for the write that precedes the key post;
/// a refusal leaves the bare transcript.
fn clipboard_text<'a>(
    write: ClipboardWrite,
    spacing: SpacingPolicy,
    protected: &crate::insertion_spacing::ProtectedWords,
    caret: CaretContext,
    text: &'a str,
) -> std::borrow::Cow<'a, str> {
    match write {
        ClipboardWrite::Refusal => std::borrow::Cow::Borrowed(text),
        ClipboardWrite::Paste => crate::insertion_spacing::joined(spacing, protected, caret, text),
    }
}

fn refuse_after_clipboard_write<W, C>(
    reason: ClipboardOnlyReason,
    verification: crate::frontmost::VerificationEvidence,
    write_clipboard: &mut W,
    pasteboard_unchanged: &mut C,
) -> Result<FirstPastePreflight, InjectionError>
where
    W: FnMut(ClipboardWrite) -> Result<Option<i64>, InjectionError>,
    C: FnMut(PasteboardChangeToken) -> bool,
{
    let pasteboard_change = write_clipboard(ClipboardWrite::Refusal)?.map(PasteboardChangeToken);
    let reason = match pasteboard_change {
        Some(token) if pasteboard_unchanged(token) => reason,
        _ => ClipboardOnlyReason::ClipboardChanged,
    };
    Ok(FirstPastePreflight::Refused {
        reason,
        verification,
    })
}

fn first_paste_preflight<V, F, W, C>(
    mut verify: V,
    mut focused_state: F,
    mut write_clipboard: W,
    mut pasteboard_unchanged: C,
) -> Result<FirstPastePreflight, InjectionError>
where
    V: FnMut() -> crate::frontmost::VerificationEvidence,
    F: FnMut() -> FocusedFieldState,
    W: FnMut(ClipboardWrite) -> Result<Option<i64>, InjectionError>,
    C: FnMut(PasteboardChangeToken) -> bool,
{
    let initial_verification = timed_verification(0, &mut verify);
    if !initial_verification.verified() {
        return refuse_after_clipboard_write(
            ClipboardOnlyReason::TargetChanged,
            initial_verification,
            &mut write_clipboard,
            &mut pasteboard_unchanged,
        );
    }

    let focused_state = focused_state();
    // AX can block while activation changes. Always classify the post-AX
    // target before deciding whether the observed field itself was editable.
    let post_ax_verification = timed_verification(1, &mut verify);
    if !post_ax_verification.verified() {
        return refuse_after_clipboard_write(
            ClipboardOnlyReason::TargetChanged,
            post_ax_verification,
            &mut write_clipboard,
            &mut pasteboard_unchanged,
        );
    }
    if focused_state == FocusedFieldState::NonEditable {
        return refuse_after_clipboard_write(
            ClipboardOnlyReason::FocusNotEditable,
            post_ax_verification,
            &mut write_clipboard,
            &mut pasteboard_unchanged,
        );
    }

    let pasteboard_change = write_clipboard(ClipboardWrite::Paste)?.map(PasteboardChangeToken);
    let post_clipboard_verification = timed_verification(2, &mut verify);
    // Inspect only the content-free change token, and do so before returning a
    // target result: an external clipboard write during verification means the
    // transcript is no longer proven ready regardless of target state.
    let Some(pasteboard_change) = pasteboard_change else {
        return Ok(FirstPastePreflight::Refused {
            reason: ClipboardOnlyReason::ClipboardChanged,
            verification: post_clipboard_verification,
        });
    };
    if !pasteboard_unchanged(pasteboard_change) {
        return Ok(FirstPastePreflight::Refused {
            reason: ClipboardOnlyReason::ClipboardChanged,
            verification: post_clipboard_verification,
        });
    }
    if !post_clipboard_verification.verified() {
        return Ok(FirstPastePreflight::Refused {
            reason: ClipboardOnlyReason::TargetChanged,
            verification: post_clipboard_verification,
        });
    }

    Ok(FirstPastePreflight::Ready {
        verification: post_clipboard_verification,
        pasteboard_change,
    })
}

fn timed_verification(
    index: usize,
    verify: &mut impl FnMut() -> crate::frontmost::VerificationEvidence,
) -> crate::frontmost::VerificationEvidence {
    let retry = dt::is_retry();
    let _timer = dt::Timer::new(if retry {
        |r| &mut r.retry_target_verification.elapsed_us
    } else {
        match index {
            0 => |r| &mut r.target_verification[0].elapsed_us,
            1 => |r| &mut r.target_verification[1].elapsed_us,
            _ => |r| &mut r.target_verification[2].elapsed_us,
        }
    });
    let evidence = verify();
    dt::record(|r| {
        let field = if r.native_paste_retry_count > 0 {
            &mut r.retry_target_verification
        } else {
            &mut r.target_verification[index]
        };
        field.lookup_retry_count = M::measured(evidence.retry_count);
        field.outcome = M::measured(evidence.outcome);
    });
    evidence
}

fn wait_for_native_retry(wait: impl FnOnce()) {
    // Entry is counted even when the subsequent safety checks refuse.
    dt::record(|r| r.native_paste_retry_count = 1);
    let _timer = dt::Timer::new(|r| &mut r.retry_wait_us);
    wait();
}

fn retry_paste_if_safe<F, V, C, P>(
    mut focused_state: F,
    mut verify: V,
    mut pasteboard_unchanged: C,
    mut paste: P,
    authority: Option<&PasteAttempt>,
) -> (InjectionOutcome, crate::frontmost::VerificationEvidence)
where
    F: FnMut() -> FocusedFieldState,
    V: FnMut() -> crate::frontmost::VerificationEvidence,
    C: FnMut() -> bool,
    P: FnMut() -> Result<PostDecision, String>,
{
    let focused_state = focused_state();
    let verification = timed_verification(0, &mut verify);
    let clipboard_current = pasteboard_unchanged();
    if let Some(reason) = authority.and_then(PasteAttempt::stop_reason) {
        return (InjectionOutcome::Stopped(reason), verification);
    }
    if !clipboard_current {
        return (
            InjectionOutcome::ClipboardOnly(ClipboardOnlyReason::ClipboardChanged),
            verification,
        );
    }
    if !verification.verified() {
        return (
            InjectionOutcome::ClipboardOnly(ClipboardOnlyReason::TargetChanged),
            verification,
        );
    }
    if focused_state == FocusedFieldState::NonEditable {
        return (
            InjectionOutcome::ClipboardOnly(ClipboardOnlyReason::FocusNotEditable),
            verification,
        );
    }
    let outcome = match paste() {
        Ok(decision) => post_decision_outcome(decision, &mut pasteboard_unchanged),
        Err(_) => InjectionOutcome::ClipboardOnly(ClipboardOnlyReason::PasteFailed),
    };
    (outcome, verification)
}

fn post_decision_outcome(
    decision: PostDecision,
    mut clipboard_current: impl FnMut() -> bool,
) -> InjectionOutcome {
    match decision {
        PostDecision::Posted => InjectionOutcome::AutoPasted,
        PostDecision::Stopped(reason) => InjectionOutcome::Stopped(reason),
        PostDecision::Refused => InjectionOutcome::ClipboardOnly(if clipboard_current() {
            ClipboardOnlyReason::TargetChanged
        } else {
            ClipboardOnlyReason::ClipboardChanged
        }),
    }
}

/// Write `text` to the clipboard. Factored out of `inject_text` so the
/// transform apply/undo path (`transform_apply.rs`, issue #312 PR-B2) can
/// reuse the exact same clipboard-write primitive — both the initial
/// house-rule write (proposed text, before anything else is attempted) and
/// the later restore of the user's original clipboard contents — instead of
/// duplicating the `arboard` call.
pub(crate) fn write_clipboard_text(text: &str) -> Result<(), String> {
    let mut clipboard =
        Clipboard::new().map_err(|e| format!("Failed to access clipboard: {}", e))?;
    clipboard
        .set_text(text)
        .map_err(|e| format!("Failed to copy to clipboard: {}", e))?;
    Ok(())
}

#[cfg(target_os = "macos")]
pub(crate) fn pasteboard_change_count() -> Option<i64> {
    let started = Instant::now();
    let result = autoreleasepool(|_| {
        use objc2_app_kit::NSPasteboard;

        Some(NSPasteboard::generalPasteboard().changeCount() as i64)
    });
    let duration = dt::us(started);
    if POST_BOUNDARY.with(std::cell::Cell::get) {
        POST_PASTEBOARD.with(|p| {
            let (count, elapsed) = p.get();
            p.set((count + 1, elapsed + duration));
        });
    } else {
        dt::record(|r| {
            r.pasteboard_check_count += 1;
            dt::add(&mut r.pasteboard_check_us, duration);
        });
    }
    result
}

#[cfg(target_os = "macos")]
thread_local! {
    static POST_BOUNDARY: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    static POST_PASTEBOARD: std::cell::Cell<(u64, u64)> = const { std::cell::Cell::new((0, 0)) };
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn pasteboard_change_count() -> Option<i64> {
    None
}

fn write_clipboard_text_with_change_count(text: &str) -> Result<Option<i64>, String> {
    write_clipboard_text(text)?;
    Ok(pasteboard_change_count())
}

fn authorized_clipboard_write(
    text: &str,
    authority: Option<&PasteAttempt>,
) -> Result<Option<i64>, InjectionError> {
    let _timer = dt::Timer::new(|r| &mut r.clipboard_write_us);
    match authority {
        Some(attempt) => attempt
            .mutate(|| write_clipboard_text_with_change_count(text))
            .map_err(InjectionError::Stopped)?
            .map_err(InjectionError::ClipboardWrite),
        None => {
            write_clipboard_text_with_change_count(text).map_err(InjectionError::ClipboardWrite)
        }
    }
}

fn smart_refusal_reason(
    expected_pasteboard_change: Option<i64>,
    current_pasteboard_change: Option<i64>,
) -> ClipboardOnlyReason {
    if expected_pasteboard_change == current_pasteboard_change {
        ClipboardOnlyReason::SmartTargetUnavailable
    } else {
        ClipboardOnlyReason::ClipboardChanged
    }
}

/// A fully written, owner-only caption temp file. Preparing it may perform
/// blocking filesystem work; publishing is a single atomic rename so callers
/// can hold a short generation fence without holding it across write/flush.
pub(crate) struct PreparedCaption {
    tmp: std::path::PathBuf,
    target: std::path::PathBuf,
}

impl PreparedCaption {
    pub(crate) fn publish(self) -> bool {
        std::fs::rename(&self.tmp, &self.target).is_ok()
    }
}

impl Drop for PreparedCaption {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.tmp);
    }
}

pub(crate) fn prepare_mirrored_caption(text: &str) -> Option<PreparedCaption> {
    let dir = dirs::data_dir()?.join("local-dictation");
    prepare_caption_to(&dir, text)
}

/// Remove only the published caption. Orphan-temp cleanup is deliberately not
/// performed under a recording-generation fence.
pub(crate) fn remove_published_mirrored_caption() {
    let Some(dir) = dirs::data_dir().map(|d| d.join("local-dictation")) else {
        return;
    };
    let _ = std::fs::remove_file(dir.join("latest-caption.json"));
}

/// Delete the mirrored caption. Called when the setting is switched off, so
/// the last thing the user said does not outlive their consent to share it.
pub fn remove_mirrored_caption() {
    let Some(dir) = dirs::data_dir().map(|d| d.join("local-dictation")) else {
        return;
    };
    remove_caption_in(&dir);
}

/// Separated for the same reason as `write_caption_to`: testable against a
/// temp directory. Removes any orphaned temp alongside the caption itself --
/// a crashed write leaves one behind, and it holds the same speech.
fn remove_caption_in(dir: &std::path::Path) {
    let _ = std::fs::remove_file(dir.join("latest-caption.json"));
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        if name.starts_with("latest-caption.json.tmp.") {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

/// Atomic write (temp file + rename) of the caption JSON to
/// `<dir>/latest-caption.json`. Returns false (no write) for empty/whitespace
/// text. Separated from the production preparation seam so it can be unit-tested
/// against a temp directory.
fn prepare_caption_to(dir: &std::path::Path, text: &str) -> Option<PreparedCaption> {
    if text.trim().is_empty() {
        return None;
    }
    if std::fs::create_dir_all(dir).is_err() {
        return None;
    }
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let payload = serde_json::json!({ "text": text, "timestamp": ts });
    let Ok(bytes) = serde_json::to_vec(&payload) else {
        return None;
    };
    let target = dir.join("latest-caption.json");
    // Pid *and* a per-write counter. Pid alone gave two overlapping writes from
    // the same process one temp path, so they could interleave into a single
    // file and rename a spliced caption into place. Best-effort or not, that is
    // a wrong transcript rather than a missing one.
    static WRITE_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let seq = WRITE_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let tmp = dir.join(format!(
        "latest-caption.json.tmp.{}.{}",
        std::process::id(),
        seq
    ));
    // Owner-only, applied at create time rather than after the write. This file
    // holds a verbatim record of the last thing the user said out loud, and the
    // default 0666-minus-umask makes that readable by every account on the
    // machine. Chmod-after-write left a window where the content was already on
    // disk at the permissive mode; `mode()` closes it because the kernel applies
    // it in the same open() that creates the file.
    // `create_new` is what makes the mode authoritative, so a leftover temp from
    // a crashed run holding this pid must be cleared or every later write fails.
    let _ = std::fs::remove_file(&tmp);
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    // Fail closed: any failure removes the temp file rather than leaving
    // verbatim transcript content behind at an unknown mode.
    let wrote = match options.open(&tmp) {
        Ok(mut file) => {
            use std::io::Write;
            file.write_all(&bytes).is_ok() && file.flush().is_ok()
        }
        Err(_) => false,
    };
    if !wrote {
        let _ = std::fs::remove_file(&tmp);
        return None;
    }
    Some(PreparedCaption { tmp, target })
}

#[cfg(test)]
fn write_caption_to(dir: &std::path::Path, text: &str) -> bool {
    prepare_caption_to(dir, text).is_some_and(PreparedCaption::publish)
}

/// Exact-field delivery for the opt-in mode. The destination module chooses
/// its transport once and never falls through to the ordinary paste route.
pub(crate) fn inject_with_destination_authorized(
    text: &str,
    auto_paste: bool,
    delay_ms: u64,
    target: &crate::frontmost::DeliveryTargetSnapshot,
    smart: &crate::smart_destination::Snapshot,
    insertion: &InsertionPolicy,
    authority: Option<&PasteAttempt>,
) -> Result<InjectionResult, String> {
    let result = resolved_injection(inject_with_destination(
        text, auto_paste, delay_ms, target, smart, insertion, authority,
    ));
    if let Ok(InjectionResult {
        outcome: InjectionOutcome::Stopped(reason),
        ..
    }) = &result
    {
        tracing::info!(target: "pipeline", event_code = "pipeline.paste_safety", phase_code = "authority",
            outcome_code = reason.code(), "Paste safety decision");
    }
    result
}

fn inject_with_destination(
    text: &str,
    auto_paste: bool,
    delay_ms: u64,
    target: &crate::frontmost::DeliveryTargetSnapshot,
    smart: &crate::smart_destination::Snapshot,
    insertion: &InsertionPolicy,
    authority: Option<&PasteAttempt>,
) -> Result<InjectionResult, InjectionError> {
    if let Some(reason) = authority.and_then(PasteAttempt::stop_reason) {
        return Err(InjectionError::Stopped(reason));
    }
    if matches!(smart, crate::smart_destination::Snapshot::Disabled) || !auto_paste {
        return inject_text_with_policy(
            text, auto_paste, delay_ms, target, false, insertion, authority,
        );
    }
    if smart.uses_normal_paste() {
        // Unverified: Smart destination proved no field, so use normal paste,
        // but keep its secure-field promise against the field focused now.
        return inject_text_with_policy(
            text, auto_paste, delay_ms, target, true, insertion, authority,
        );
    }
    if text.trim().is_empty() {
        return Ok(InjectionResult {
            outcome: InjectionOutcome::NoText,
            verification: None,
        });
    }
    // Smart destination inserts into a retained field it does not read, so it
    // keeps exact insertion; `insertion` applies to the normal paste route only.
    let pasteboard_change = authorized_clipboard_write(text, authority)?;
    let accessible = is_accessibility_enabled();
    dt::record(|r| r.accessibility = M::measured(accessible));
    let outcome = match pasteboard_change {
        None => InjectionOutcome::ClipboardOnly(ClipboardOnlyReason::ClipboardChanged),
        Some(change) if pasteboard_change_count() != Some(change) => {
            InjectionOutcome::ClipboardOnly(ClipboardOnlyReason::ClipboardChanged)
        }
        Some(_) if !accessible => {
            InjectionOutcome::ClipboardOnly(ClipboardOnlyReason::AccessibilityDenied)
        }
        Some(change) => match crate::smart_destination::insert(smart, text, change, authority) {
            crate::smart_destination::InsertOutcome::Posted => InjectionOutcome::AutoPasted,
            crate::smart_destination::InsertOutcome::Refused => {
                match authority.and_then(PasteAttempt::stop_reason) {
                    Some(reason) => InjectionOutcome::Stopped(reason),
                    None => InjectionOutcome::ClipboardOnly(smart_refusal_reason(
                        pasteboard_change,
                        pasteboard_change_count(),
                    )),
                }
            }
        },
    };
    Ok(InjectionResult {
        outcome,
        verification: None,
    })
}

/// Copy text to clipboard and optionally simulate Cmd+V paste.
/// The async caller applies `delay_ms` before dispatching this function to the
/// main thread; the value is retained here only for timing telemetry.
/// Auto-paste is bound to the complete native target snapshot frozen at the
/// accepted recording transition. Target verification is repeated after the
/// focused-field query and before either key post, closing focus changes during
/// those potentially blocking operations.
/// `refuse_secure` keeps a positively secure focused field clipboard-only.
/// `insertion` allows one leading space when the character before the caret,
/// read in the same focus query, ends a word, and lowercases a common first
/// word when that character continues a sentence (see `insertion_spacing`).
fn inject_text_with_policy(
    text: &str,
    auto_paste: bool,
    delay_ms: u64,
    delivery_target: &crate::frontmost::DeliveryTargetSnapshot,
    refuse_secure: bool,
    insertion: &InsertionPolicy,
    authority: Option<&PasteAttempt>,
) -> Result<InjectionResult, InjectionError> {
    let inject_started = Instant::now();
    tracing::debug!(target: "pipeline", "inject_text called with auto_paste={}, delay_ms={}, text_len={}", auto_paste, delay_ms, text.len());

    // Skip if text is empty
    if text.trim().is_empty() {
        tracing::info!(target: "pipeline", "inject_text: text is empty, skipping");
        return Ok(InjectionResult {
            outcome: InjectionOutcome::NoText,
            verification: None,
        });
    }

    // If auto-paste is disabled, we're done. This path has no permission
    // sample or Rust permission cache: populating diagnostic accessibility
    // would add an AXIsProcessTrusted call. Leave it unavailable rather than
    // adding a delivery-path AX call or presenting stale UI state as current.
    if !auto_paste {
        authorized_clipboard_write(text, authority)?;
        let clipboard_ms = inject_started.elapsed().as_millis() as u64;
        tracing::info!(target: "pipeline", "inject_text: text copied to clipboard");
        tracing::info!(
            target: "pipeline",
            clipboard_ms,
            delay_ms = 0_u64,
            focus_ms = 0_u64,
            key_event_ms = 0_u64,
            total_ms = inject_started.elapsed().as_millis() as u64,
            "inject timing"
        );
        return Ok(InjectionResult {
            outcome: InjectionOutcome::ClipboardOnly(ClipboardOnlyReason::AutoPasteDisabled),
            verification: None,
        });
    }

    {
        use std::thread;
        use std::time::Duration;

        // Check accessibility permission before attempting paste simulation (macOS only)
        let accessible = is_accessibility_enabled();
        dt::record(|r| r.accessibility = M::measured(accessible));
        if !accessible {
            authorized_clipboard_write(text, authority)?;
            tracing::warn!(target: "pipeline", "inject_text: accessibility permission not granted — text in clipboard only");
            return Ok(InjectionResult {
                outcome: InjectionOutcome::ClipboardOnly(ClipboardOnlyReason::AccessibilityDenied),
                verification: None,
            });
        }

        // Guard against pasting when nothing editable is focused (e.g. Finder
        // desktop). A synthetic Cmd+V there drops a stray .textClipping file
        // instead of pasting. Only skip when we POSITIVELY determine the focused
        // element is non-editable; on any uncertainty we allow the paste so the
        // common "a field is focused" case is never broken. See
        // `focused_field_state` for the false-negative bias.
        let mut focus_ms = 0_u64;
        let mut clipboard_ms = 0_u64;
        let target_is_finder = delivery_target_is_finder(delivery_target);
        let spacing = insertion
            .spacing
            .for_bundle(delivery_target_bundle_id(delivery_target));
        let caret = std::cell::Cell::new(CaretContext::Unavailable);
        let preflight = first_paste_preflight(
            || crate::frontmost::verify_delivery_target(delivery_target, true),
            || {
                // Outside Finder, when neither secure-field refusal nor prose
                // caret spacing is active, `scope_non_editable_to_finder` and
                // `secure_field_policy` allow every possible focus state.
                // Skip cross-process AX IPC (and its osascript fallback) entirely.
                if !target_is_finder && !refuse_secure && spacing != SpacingPolicy::Prose {
                    return FocusedFieldState::Unknown;
                }
                let started = Instant::now();
                let mut observed = CaretContext::Unavailable;
                let reading = (spacing == SpacingPolicy::Prose).then_some(&mut observed);
                let state = secure_field_policy(
                    scope_non_editable_to_finder(
                        focused_field_state_reading(reading),
                        target_is_finder,
                    ),
                    refuse_secure,
                );
                caret.set(observed);
                focus_ms = started.elapsed().as_millis() as u64;
                state
            },
            |write| {
                let started = Instant::now();
                let delivered =
                    clipboard_text(write, spacing, &insertion.protected, caret.get(), text);
                // Content-free: whether the text was adjusted, never the text.
                tracing::debug!(target: "pipeline", joined = matches!(delivered, std::borrow::Cow::Owned(_)), "inject_text: insertion spacing");
                let result = authorized_clipboard_write(&delivered, authority);
                clipboard_ms = started.elapsed().as_millis() as u64;
                result
            },
            |token| pasteboard_change_count() == Some(token.0),
        )?;
        let (mut verification, expected_pasteboard_change) = match preflight {
            FirstPastePreflight::Ready {
                verification,
                pasteboard_change,
            } => (verification, pasteboard_change),
            FirstPastePreflight::Refused {
                reason,
                verification,
            } => {
                tracing::info!(
                    target: "pipeline",
                    clipboard_ms,
                    delay_ms,
                    focus_ms,
                    key_event_ms = 0_u64,
                    total_ms = inject_started.elapsed().as_millis() as u64,
                    "inject timing"
                );
                // Target change, non-editable focus, and clipboard interference
                // share this exit; name the reason so they stay separable.
                tracing::warn!(
                    target: "pipeline",
                    outcome_code = InjectionOutcome::ClipboardOnly(reason).code(),
                    verification_code = verification.outcome.as_str(),
                    "inject_text: first paste preflight refused before key post"
                );
                return Ok(InjectionResult {
                    outcome: InjectionOutcome::ClipboardOnly(reason),
                    verification: Some(verification),
                });
            }
        };
        tracing::info!(target: "pipeline", "inject_text: text copied to clipboard");

        // Simulate paste keystroke, retry once on failure
        let key_event_started = Instant::now();
        let final_check = || {
            crate::frontmost::delivery_target_is_active(delivery_target)
                && pasteboard_change_count() == Some(expected_pasteboard_change.0)
        };
        let outcome = match post_paste_native_guarded(3, authority, final_check) {
            Ok(decision) => post_decision_outcome(decision, || {
                pasteboard_change_count() == Some(expected_pasteboard_change.0)
            }),
            Err(first_err) => {
                tracing::warn!(target: "pipeline", "inject_text: first paste attempt failed: {}, retrying in 100ms", first_err);
                // Count entry before waiting: a refused retry is still a retry.
                wait_for_native_retry(|| thread::sleep(Duration::from_millis(100)));

                let (retry_outcome, retry_verification) = retry_paste_if_safe(
                    || {
                        if !target_is_finder && !refuse_secure {
                            return FocusedFieldState::Unknown;
                        }
                        let started = Instant::now();
                        let state = secure_field_policy(
                            scope_non_editable_to_finder(focused_field_state(), target_is_finder),
                            refuse_secure,
                        );
                        focus_ms = focus_ms.saturating_add(started.elapsed().as_millis() as u64);
                        state
                    },
                    || crate::frontmost::verify_delivery_target(delivery_target, true),
                    // Content-free NSPasteboard generation equality proves
                    // nothing else wrote the clipboard after Murmur. Never
                    // read arbitrary clipboard content on this path.
                    || pasteboard_change_count() == Some(expected_pasteboard_change.0),
                    || post_paste_native_guarded(3, authority, final_check),
                    authority,
                );
                verification = retry_verification;
                retry_outcome
            }
        };
        tracing::info!(
            target: "pipeline",
            clipboard_ms,
            delay_ms,
            focus_ms,
            key_event_ms = key_event_started.elapsed().as_millis() as u64,
            total_ms = inject_started.elapsed().as_millis() as u64,
            "inject timing"
        );
        Ok(InjectionResult {
            outcome,
            verification: Some(verification),
        })
    }
}

#[cfg(target_os = "linux")]
fn post_paste_native_guarded(
    _hold_ms: u64,
    _authority: Option<&PasteAttempt>,
    _final_check: impl FnOnce() -> bool,
) -> Result<PostDecision, String> {
    Err("Native paste requires macOS".into())
}

#[cfg(target_os = "macos")]
fn create_native_paste_events(
) -> Result<(core_graphics::event::CGEvent, core_graphics::event::CGEvent), String> {
    use core_graphics::event::{CGEvent, CGEventFlags, KeyCode};
    use core_graphics::event_source::{CGEventSource, CGEventSourceStateID};

    let source = CGEventSource::new(CGEventSourceStateID::HIDSystemState).map_err(|_| {
        dt::record(|r| {
            if r.native_paste_retry_count == 0 {
                r.first_failure = M::measured(dt::FirstFailure::SourceCreate);
            }
        });
        "could not create CGEvent source".to_string()
    })?;
    let key_down =
        CGEvent::new_keyboard_event(source.clone(), KeyCode::ANSI_V, true).map_err(|_| {
            dt::record(|r| {
                if r.native_paste_retry_count == 0 {
                    r.first_failure = M::measured(dt::FirstFailure::KeyDownCreate);
                }
            });
            "could not create Cmd+V key-down event".to_string()
        })?;
    let key_up = CGEvent::new_keyboard_event(source, KeyCode::ANSI_V, false).map_err(|_| {
        dt::record(|r| {
            if r.native_paste_retry_count == 0 {
                r.first_failure = M::measured(dt::FirstFailure::KeyUpCreate);
            }
        });
        "could not create Cmd+V key-up event".to_string()
    })?;
    key_down.set_flags(CGEventFlags::CGEventFlagCommand);
    key_up.set_flags(CGEventFlags::CGEventFlagCommand);
    Ok((key_down, key_up))
}

#[cfg(target_os = "macos")]
pub(crate) fn simulate_smart_paste_native_guarded(
    authority: Option<&PasteAttempt>,
    final_check: impl FnOnce() -> bool,
) -> Result<PostDecision, String> {
    post_paste_native_guarded(10, authority, final_check)
}

#[cfg(target_os = "macos")]
fn post_paste_native_guarded(
    hold_ms: u64,
    authority: Option<&PasteAttempt>,
    final_check: impl FnOnce() -> bool,
) -> Result<PostDecision, String> {
    use core_graphics::event::CGEventTapLocation;
    use std::thread;
    use std::time::Duration;

    crate::frontmost::clear_pending_focus_proof();
    let construction_started = Instant::now();
    let events = create_native_paste_events();
    let construction_us = dt::us(construction_started);
    let (key_down, key_up) = match events {
        Ok(events) => events,
        Err(error) => {
            dt::record(|r| {
                let p = if r.native_paste_retry_count > 0 {
                    &mut r.retry_post
                } else {
                    &mut r.native_post
                };
                p.event_construction_us = M::measured(construction_us);
                p.outcome = M::measured(dt::PostOutcome::ConstructionFailed);
            });
            return Err(error);
        }
    };
    // Register before the proof; publish progress using only atomic stores
    // across proof/commit/post. Normal completion still publishes after key-up.
    let progress = dt::PostingProgress::new(construction_us);
    let mut posted_at = None;
    let mut down_us = None;
    let mut hold_us = None;
    let mut up_us = None;
    let mut post = || {
        let started = Instant::now();
        posted_at = Some(started);
        progress.started(dt::PostStep::Down, started);
        key_down.post(CGEventTapLocation::HID);
        let elapsed = dt::us(started);
        down_us = Some(elapsed);
        progress.finished(dt::PostStep::Down, elapsed);
        let started = Instant::now();
        progress.started(dt::PostStep::Hold, started);
        // Always release the key, including when cancellation races the post.
        thread::sleep(Duration::from_millis(hold_ms));
        let elapsed = dt::us(started);
        hold_us = Some(elapsed);
        progress.finished(dt::PostStep::Hold, elapsed);
        let started = Instant::now();
        progress.started(dt::PostStep::Up, started);
        key_up.post(CGEventTapLocation::HID);
        let elapsed = dt::us(started);
        up_us = Some(elapsed);
        progress.finished(dt::PostStep::Up, elapsed);
    };
    POST_BOUNDARY.with(|p| p.set(true));
    let posted = match authority {
        Some(attempt) => attempt.post(final_check, post),
        None => {
            if final_check() {
                post();
                PostDecision::Posted
            } else {
                PostDecision::Refused
            }
        }
    };
    POST_BOUNDARY.with(|p| p.set(false));
    let (checks, elapsed) = POST_PASTEBOARD.with(|p| p.replace((0, 0)));
    if checks > 0 {
        dt::record(|r| {
            r.pasteboard_check_count += checks;
            dt::add(&mut r.pasteboard_check_us, elapsed);
        });
    }
    if let Some(at) = posted_at {
        dt::posted_at(at);
    }
    dt::record(|r| {
        let p = if r.native_paste_retry_count > 0 {
            &mut r.retry_post
        } else {
            &mut r.native_post
        };
        p.event_construction_us = M::measured(construction_us);
        if let Some(value) = down_us {
            p.key_down_post_us = M::measured(value);
        }
        if let Some(value) = hold_us {
            p.key_hold_us = M::measured(value);
        }
        if let Some(value) = up_us {
            p.key_up_post_us = M::measured(value);
        }
        p.outcome = M::measured(match posted {
            PostDecision::Posted => dt::PostOutcome::Posted,
            PostDecision::Refused => dt::PostOutcome::Refused,
            PostDecision::Stopped(_) => dt::PostOutcome::Stopped,
        });
    });
    crate::frontmost::emit_pending_focus_proof();
    if !posted.is_posted() {
        return Ok(posted);
    }
    tracing::debug!(target: "pipeline", event_code = "pipeline.paste_safety", phase_code = "post", outcome_code = "key_posted", "Paste safety decision");
    Ok(PostDecision::Posted)
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn simulate_paste_native() -> Result<(), String> {
    Err("native paste is unavailable on this platform".to_string())
}

#[cfg(target_os = "macos")]
pub(crate) fn run_osascript_with_timeout(script: &str) -> Result<std::process::Output, String> {
    run_osascript_with_deadline(script, std::time::Duration::from_millis(250))
}

/// Tests pass a generous deadline: cold-starting `osascript` on a loaded CI
/// runner can exceed the production 250 ms.
#[cfg(target_os = "macos")]
fn run_osascript_with_deadline(
    script: &str,
    timeout: std::time::Duration,
) -> Result<std::process::Output, String> {
    use std::io::Read;
    use std::process::{Command, Stdio};
    use std::thread;
    use std::time::Duration;

    const POLL_INTERVAL: Duration = Duration::from_millis(5);

    let mut child = Command::new("osascript")
        .arg("-e")
        .arg(script)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("Failed to run osascript: {error}"))?;
    let started = Instant::now();

    loop {
        match child
            .try_wait()
            .map_err(|error| format!("Failed to wait for osascript: {error}"))?
        {
            Some(status) => {
                let mut stdout = Vec::new();
                let mut stderr = Vec::new();
                if let Some(mut pipe) = child.stdout.take() {
                    pipe.read_to_end(&mut stdout)
                        .map_err(|error| format!("Failed to read osascript output: {error}"))?;
                }
                if let Some(mut pipe) = child.stderr.take() {
                    pipe.read_to_end(&mut stderr)
                        .map_err(|error| format!("Failed to read osascript error: {error}"))?;
                }
                return Ok(std::process::Output {
                    status,
                    stdout,
                    stderr,
                });
            }
            None if started.elapsed() >= timeout => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!(
                    "osascript timed out after {}ms",
                    timeout.as_millis()
                ));
            }
            None => thread::sleep(POLL_INTERVAL),
        }
    }
}

/// Result of inspecting whatever UI element currently owns keyboard focus.
///
/// The paste guard only skips the paste on a positive `NonEditable` reading,
/// which is reserved for a small DENYLIST of confirmed desktop-style /
/// no-text-field roles (see `is_non_editable_desktop_role`). Every other case —
/// a recognised editable role, an unrecognised role, an empty/`missing value`
/// result, or any AX query failure — maps to `Editable`/`Unknown`, both of which
/// the guard treats as ALLOW PASTE. The bias is intentional: skipping a real
/// paste (which strands the user's transcription) is worse than the stray
/// `.textClipping` the denylist guards against, and web/Electron contenteditable
/// chat boxes (Slack, Discord, Notion, Gmail, Teams, WhatsApp Web) surface as
/// `AXGroup` / `AXWebArea` / `AXUnknown…` depending on the Chromium/WebKit
/// version, so they must never be denied.
///
/// On non-macOS builds the `Editable`/`NonEditable` variants are only
/// constructed by `classify_focused_role`, which there is test-only.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum FocusedFieldState {
    /// Focused element is a clearly editable text control — paste is safe.
    Editable,
    /// Focused element is positively non-editable (button, image, desktop, …).
    NonEditable,
    /// Could not determine — default to allowing the paste (current behavior).
    Unknown,
    /// A secure (password) text control. Pasteable under the normal policy;
    /// `secure_field_policy` decides before preflight sees it.
    Secure,
}

/// Resolve `Secure` before the paste preflight: the normal policy pastes into
/// it as an editable field, while the Smart destination fallback refuses it.
fn secure_field_policy(state: FocusedFieldState, refuse_secure: bool) -> FocusedFieldState {
    match state {
        FocusedFieldState::Secure if refuse_secure => FocusedFieldState::NonEditable,
        FocusedFieldState::Secure => FocusedFieldState::Editable,
        state => state,
    }
}

/// Classify an Accessibility role string as an editable text control.
///
/// Returns `true` for roles that accept typed/pasted text (text fields, text
/// areas, combo/search boxes, etc.) and `false` for everything else. Kept pure
/// (no I/O) so it can be unit-tested without invoking osascript. Matching is
/// exact against the AX role constants reported by System Events.
///
/// Reached only via `classify_focused_role` (macOS) or unit tests; suppress the
/// dead-code lint on non-macOS non-test builds.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn is_editable_text_role(role: &str) -> bool {
    matches!(
        role.trim(),
        "AXTextField"
            | "AXTextArea"
            | "AXComboBox"
            | "AXSearchField"
            | "AXSecureTextField"
            | "AXTokenField"
    )
}

/// Classify an Accessibility role string as a confirmed non-editable,
/// desktop-style focus where a synthetic Cmd+V drops a stray `.textClipping`
/// instead of inserting text (bug #195: Finder desktop / file lists / toolbar
/// buttons with no text field focused).
///
/// This is a deliberately small DENYLIST, not an allowlist. We only suppress the
/// paste for roles we positively know cannot accept text in the reproducing
/// contexts. Crucially it EXCLUDES `AXGroup`, `AXWebArea`, and any unrecognised
/// role, because web/Electron contenteditable chat boxes (Slack, Discord,
/// Notion, Gmail, Teams, WhatsApp Web) report those depending on the
/// Chromium/WebKit version — denying them would silently swallow the app's
/// primary use case. Kept pure (no I/O) so it can be unit-tested without
/// invoking osascript. Matching is exact against the canonical AX role casing
/// reported by System Events.
///
/// Reached only via `classify_focused_role` (macOS) or unit tests; suppress the
/// dead-code lint on non-macOS non-test builds.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn is_non_editable_desktop_role(role: &str) -> bool {
    matches!(
        role.trim(),
        // Finder desktop / icon view, file lists and outlines, scrollable
        // containers, toolbar buttons, plain labels, and the browser column
        // view — the focus roles a no-text-field desktop context reports.
        "AXImage"
            | "AXScrollArea"
            | "AXList"
            | "AXButton"
            | "AXStaticText"
            | "AXTable"
            | "AXOutline"
            | "AXBrowser"
    )
}

/// Determine whether the frontmost app currently has an editable text element
/// focused, returning a tri-state so callers can apply a false-negative bias.
///
/// Queries the frontmost process directly with AppKit and Accessibility APIs.
/// If that native query fails, the previous System Events implementation is
/// retained as a compatibility fallback. Any complete failure or unrecognised
/// role yields `Unknown`, so the caller defaults to allowing the paste.
fn focused_field_state() -> FocusedFieldState {
    focused_field_state_reading(None)
}

/// `caret`, when given, receives the character before the insertion point for
/// a plain (non-secure) text control answered by the native query. It stays
/// `Unavailable` for every other role, failure, timeout, or fallback.
#[cfg(target_os = "macos")]
fn focused_field_state_reading(caret: Option<&mut CaretContext>) -> FocusedFieldState {
    let retry = dt::is_retry();
    let _timer = dt::Timer::new(if retry {
        |r| &mut r.retry_focus_query_us
    } else {
        |r| &mut r.focus_query_us
    });
    dt::record(|r| {
        let q = if retry {
            &mut r.retry_focus_query
        } else {
            &mut r.focus_query
        };
        q.transport = M::measured(dt::Transport::Native);
    });
    let mut subrole = FocusSubroleDiagnostics::default();
    let state = focused_field_state_unmeasured(&mut subrole, caret);
    record_focus_query_completion(retry, state, &subrole);
    state
}

#[cfg(any(target_os = "macos", test))]
#[derive(Default)]
struct FocusSubroleDiagnostics {
    status: Option<i32>,
    timed_out: bool,
}

#[cfg(any(target_os = "macos", test))]
impl FocusSubroleDiagnostics {
    // Keep subrole evidence local: no accumulator lock during the AX query.
    fn observe(&mut self, status: i32) {
        self.status = Some(status);
        self.timed_out |= status == -25204;
    }
}

#[cfg(any(target_os = "macos", test))]
fn record_focus_query_completion(
    retry: bool,
    state: FocusedFieldState,
    subrole: &FocusSubroleDiagnostics,
) {
    dt::record(|r| {
        let q = if retry {
            &mut r.retry_focus_query
        } else {
            &mut r.focus_query
        };
        if let Some(status) = subrole.status {
            q.ax_status = M::measured(status);
        }
        q.timed_out |= subrole.timed_out;
        q.outcome = M::measured(match state {
            FocusedFieldState::Editable => dt::FocusKind::Editable,
            FocusedFieldState::NonEditable => dt::FocusKind::NonEditable,
            FocusedFieldState::Secure => dt::FocusKind::Secure,
            FocusedFieldState::Unknown => dt::FocusKind::Unknown,
        });
    });
}

#[cfg(target_os = "macos")]
fn focused_field_state_unmeasured(
    subrole: &mut FocusSubroleDiagnostics,
    caret: Option<&mut CaretContext>,
) -> FocusedFieldState {
    let role = match focused_role_native(subrole, caret) {
        Ok(role) => {
            tracing::info!(target: "pipeline", "focused_field_state: native AX query completed");
            role
        }
        Err(native_err) if is_native_ax_timeout(&native_err) => {
            tracing::warn!(target: "pipeline", "focused_field_state: native AX query timed out; allowing paste");
            return FocusedFieldState::Unknown;
        }
        Err(native_err)
            if should_bypass_osascript_for_no_value(
                &native_err,
                frontmost_application_is_finder(),
            ) =>
        {
            // kAXErrorNoValue means the target app exposes no focused AX
            // element. Apps with web-backed editors can report this even while
            // their editor accepts Cmd+V. The compatibility query reaches the
            // same AX subsystem through System Events and adds process-launch
            // latency without improving the answer, so preserve the existing
            // fail-open behavior immediately. Finder remains on the fallback
            // path because its desktop/file views are the reason this safety
            // check exists.
            // Expected for web-backed editors, so it is not a warning.
            tracing::debug!(target: "pipeline", "focused_field_state: native AX query returned no focused element; allowing paste without osascript fallback");
            return FocusedFieldState::Unknown;
        }
        Err(native_err) => {
            tracing::warn!(target: "pipeline", "focused_field_state: native AX query failed: {}; falling back to osascript", native_err);
            dt::record(|r| {
                let q = if r.native_paste_retry_count > 0 {
                    &mut r.retry_focus_query
                } else {
                    &mut r.focus_query
                };
                q.transport = M::measured(dt::Transport::Osascript);
            });
            match focused_role_osascript() {
                Ok(role) => role,
                Err(fallback_err) => {
                    tracing::warn!(target: "pipeline", "focused_field_state: osascript fallback failed: {}", fallback_err);
                    return FocusedFieldState::Unknown;
                }
            }
        }
    };
    classify_focused_role(&role)
}

const FINDER_BUNDLE_ID: &str = "com.apple.finder";

/// Bundle id of a complete frozen delivery target; `None` otherwise.
fn delivery_target_bundle_id(target: &crate::frontmost::DeliveryTargetSnapshot) -> Option<&str> {
    match target {
        crate::frontmost::DeliveryTargetSnapshot::Complete(identity) => {
            Some(identity.bundle_id.as_str())
        }
        _ => None,
    }
}

/// Whether the recording's frozen delivery target is Finder. Cmd+V is posted
/// only after the preflight re-verifies this exact target, so the paste policy
/// keys off it rather than a separate, racy frontmost sample.
fn delivery_target_is_finder(target: &crate::frontmost::DeliveryTargetSnapshot) -> bool {
    matches!(
        target,
        crate::frontmost::DeliveryTargetSnapshot::Complete(identity)
            if identity.bundle_id == FINDER_BUNDLE_ID
    )
}

/// Keep a `NonEditable` verdict only when the delivery target is Finder.
///
/// The denylist exists for Finder (#195), where a synthetic Cmd+V on the
/// desktop or a file view drops a stray `.textClipping`. Other apps ignore a
/// paste that lands on a non-text element, while web-backed editors (e.g. Meta's
/// Muse) can report denylisted roles such as `AXScrollArea` for a working
/// input. Outside Finder, fail open like every other uncertain case.
fn scope_non_editable_to_finder(
    state: FocusedFieldState,
    target_is_finder: bool,
) -> FocusedFieldState {
    if state == FocusedFieldState::NonEditable && !target_is_finder {
        FocusedFieldState::Unknown
    } else {
        state
    }
}

#[cfg(target_os = "macos")]
fn is_native_ax_timeout(error: &str) -> bool {
    // kAXErrorCannotComplete is returned when the target app does not answer
    // within the per-element messaging timeout.
    error.contains("returned -25204")
}

#[cfg(target_os = "macos")]
fn is_native_ax_no_value(error: &str) -> bool {
    // kAXErrorNoValue is returned when the requested attribute exists but the
    // target app currently supplies no value for it.
    error.contains("returned -25212")
}

#[cfg(target_os = "macos")]
fn should_bypass_osascript_for_no_value(error: &str, frontmost_is_finder: Option<bool>) -> bool {
    is_native_ax_no_value(error) && frontmost_is_finder == Some(false)
}

#[cfg(target_os = "macos")]
fn frontmost_application_is_finder() -> Option<bool> {
    autoreleasepool(|_| {
        use objc2_app_kit::NSWorkspace;

        let application = NSWorkspace::sharedWorkspace().frontmostApplication()?;
        Some(
            application
                .bundleIdentifier()
                .is_some_and(|bundle_id| bundle_id.to_string() == FINDER_BUNDLE_ID),
        )
    })
}

/// Last attempted AX operation, with timeout evidence retained across the
/// complete query. Initial and native-retry queries use separate records.
#[cfg(any(target_os = "macos", test))]
fn record_focus_ax_status(status: i32) {
    dt::record(|r| {
        let q = if r.native_paste_retry_count > 0 {
            &mut r.retry_focus_query
        } else {
            &mut r.focus_query
        };
        q.ax_status = M::measured(status);
        q.timed_out |= status == -25204;
    });
}

#[cfg(target_os = "macos")]
fn focused_role_native(
    subrole_diagnostics: &mut FocusSubroleDiagnostics,
    caret: Option<&mut CaretContext>,
) -> Result<String, String> {
    autoreleasepool(|_| {
        use objc2_app_kit::NSWorkspace;
        use std::ffi::{c_char, c_void, CStr};

        type AXUIElementRef = *const c_void;
        type CFTypeRef = *const c_void;

        #[link(name = "ApplicationServices", kind = "framework")]
        extern "C" {
            fn AXUIElementCreateApplication(pid: i32) -> AXUIElementRef;
            fn AXUIElementCopyAttributeValue(
                element: AXUIElementRef,
                attribute: CFTypeRef,
                value: *mut CFTypeRef,
            ) -> i32;
            fn AXUIElementSetMessagingTimeout(element: AXUIElementRef, timeout: f32) -> i32;
            fn CFStringCreateWithCString(
                allocator: CFTypeRef,
                string: *const c_char,
                encoding: u32,
            ) -> CFTypeRef;
            fn CFStringGetCString(
                string: CFTypeRef,
                buffer: *mut c_char,
                buffer_size: isize,
                encoding: u32,
            ) -> bool;
            fn CFRelease(value: CFTypeRef);
        }

        const AX_SUCCESS: i32 = 0;
        const AX_QUERY_TIMEOUT_SECONDS: f32 = 0.025;
        const UTF8_ENCODING: u32 = 0x0800_0100;

        let frontmost = NSWorkspace::sharedWorkspace()
            .frontmostApplication()
            .ok_or_else(|| "no frontmost application".to_string())?;
        let app = unsafe { AXUIElementCreateApplication(frontmost.processIdentifier()) };
        if app.is_null() {
            return Err("could not create frontmost AX application".to_string());
        }
        let timeout_status =
            unsafe { AXUIElementSetMessagingTimeout(app, AX_QUERY_TIMEOUT_SECONDS) };
        record_focus_ax_status(timeout_status);
        if timeout_status != AX_SUCCESS {
            unsafe { CFRelease(app) };
            return Err(format!(
                "AX timeout configuration returned {timeout_status}"
            ));
        }

        let focused_attribute = unsafe {
            CFStringCreateWithCString(
                std::ptr::null(),
                c"AXFocusedUIElement".as_ptr(),
                UTF8_ENCODING,
            )
        };
        if focused_attribute.is_null() {
            unsafe { CFRelease(app) };
            return Err("could not create AX focused-element attribute".to_string());
        }
        let mut focused: CFTypeRef = std::ptr::null();
        let focused_status =
            unsafe { AXUIElementCopyAttributeValue(app, focused_attribute, &mut focused) };
        record_focus_ax_status(focused_status);
        crate::commands::permissions::note_ax_query_status(focused_status);
        unsafe { CFRelease(focused_attribute) };
        unsafe { CFRelease(app) };
        if focused_status != AX_SUCCESS || focused.is_null() {
            if !focused.is_null() {
                unsafe { CFRelease(focused) };
            }
            return Err(format!(
                "AX focused-element query returned {}",
                focused_status
            ));
        }
        let timeout_status =
            unsafe { AXUIElementSetMessagingTimeout(focused, AX_QUERY_TIMEOUT_SECONDS) };
        record_focus_ax_status(timeout_status);
        if timeout_status != AX_SUCCESS {
            unsafe { CFRelease(focused) };
            return Err(format!(
                "AX timeout configuration returned {timeout_status}"
            ));
        }

        let role_attribute = unsafe {
            CFStringCreateWithCString(std::ptr::null(), c"AXRole".as_ptr(), UTF8_ENCODING)
        };
        if role_attribute.is_null() {
            unsafe { CFRelease(focused) };
            return Err("could not create AX role attribute".to_string());
        }
        let mut role: CFTypeRef = std::ptr::null();
        let role_status =
            unsafe { AXUIElementCopyAttributeValue(focused, role_attribute, &mut role) };
        record_focus_ax_status(role_status);
        crate::commands::permissions::note_ax_query_status(role_status);
        unsafe { CFRelease(role_attribute) };
        if role_status != AX_SUCCESS || role.is_null() {
            unsafe { CFRelease(focused) };
            if !role.is_null() {
                unsafe { CFRelease(role) };
            }
            return Err(format!("AX role query returned {}", role_status));
        }

        let mut buffer = [0 as c_char; 128];
        let converted = unsafe {
            CFStringGetCString(
                role,
                buffer.as_mut_ptr(),
                buffer.len() as isize,
                UTF8_ENCODING,
            )
        };
        unsafe { CFRelease(role) };
        if !converted {
            unsafe { CFRelease(focused) };
            return Err("could not convert AX role to UTF-8".to_string());
        }
        let role = unsafe { CStr::from_ptr(buffer.as_ptr()) }
            .to_string_lossy()
            .into_owned();
        // Browser password inputs report AXTextField with an AXSecureTextField
        // subrole. Only query AXSubrole when AXRole is AXTextField so text areas,
        // web areas, and other controls avoid an unnecessary cross-process AX IPC.
        let mut secure_subrole = false;
        if role == "AXTextField" {
            let subrole_attribute = unsafe {
                CFStringCreateWithCString(std::ptr::null(), c"AXSubrole".as_ptr(), UTF8_ENCODING)
            };
            if !subrole_attribute.is_null() {
                let mut subrole: CFTypeRef = std::ptr::null();
                let subrole_status = unsafe {
                    AXUIElementCopyAttributeValue(focused, subrole_attribute, &mut subrole)
                };
                subrole_diagnostics.observe(subrole_status);
                unsafe { CFRelease(subrole_attribute) };
                if !subrole.is_null() {
                    if subrole_status == AX_SUCCESS {
                        let mut sub_buffer = [0 as c_char; 128];
                        let sub_converted = unsafe {
                            CFStringGetCString(
                                subrole,
                                sub_buffer.as_mut_ptr(),
                                sub_buffer.len() as isize,
                                UTF8_ENCODING,
                            )
                        };
                        secure_subrole = sub_converted
                            && unsafe { CStr::from_ptr(sub_buffer.as_ptr()) }.to_bytes()
                                == b"AXSecureTextField";
                    }
                    unsafe { CFRelease(subrole) };
                }
            }
        }
        if let Some(caret) = caret {
            // Same element and messaging timeout as the role query; only
            // plain text controls are read, never a secure field.
            if !secure_subrole && is_caret_readable_role(&role) {
                *caret = unsafe { caret_context_native(focused) };
            }
        }
        unsafe { CFRelease(focused) };
        if secure_subrole {
            return Ok("AXSecureTextField".to_string());
        }

        Ok(role)
    })
}

/// Text controls whose selection range and string-for-range answers are
/// trusted for insertion spacing. Token fields and secure fields are excluded.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn is_caret_readable_role(role: &str) -> bool {
    matches!(
        role.trim(),
        "AXTextField" | "AXTextArea" | "AXComboBox" | "AXSearchField"
    )
}

/// Read the one UTF-16 unit before the insertion point (or before the
/// selection a paste replaces). Any failure, unexpected type, surrogate, or
/// multi-unit answer is `Unavailable`. `focused` must be a live AX element.
#[cfg(target_os = "macos")]
unsafe fn caret_context_native(focused: *const std::ffi::c_void) -> CaretContext {
    use std::ffi::{c_char, c_void};

    type CFTypeRef = *const c_void;

    #[repr(C)]
    struct CFRange {
        location: isize,
        length: isize,
    }

    #[link(name = "ApplicationServices", kind = "framework")]
    extern "C" {
        fn AXUIElementCopyAttributeValue(
            element: CFTypeRef,
            attribute: CFTypeRef,
            value: *mut CFTypeRef,
        ) -> i32;
        fn AXUIElementCopyParameterizedAttributeValue(
            element: CFTypeRef,
            attribute: CFTypeRef,
            parameter: CFTypeRef,
            value: *mut CFTypeRef,
        ) -> i32;
        fn AXValueCreate(value_type: u32, value: *const c_void) -> CFTypeRef;
        fn AXValueGetTypeID() -> usize;
        fn AXValueGetType(value: CFTypeRef) -> u32;
        fn AXValueGetValue(value: CFTypeRef, value_type: u32, out: *mut c_void) -> bool;
        fn CFGetTypeID(value: CFTypeRef) -> usize;
        fn CFStringGetTypeID() -> usize;
        fn CFStringGetLength(string: CFTypeRef) -> isize;
        fn CFStringGetCharacterAtIndex(string: CFTypeRef, index: isize) -> u16;
        fn CFStringCreateWithCString(
            allocator: CFTypeRef,
            string: *const c_char,
            encoding: u32,
        ) -> CFTypeRef;
        fn CFRelease(value: CFTypeRef);
    }

    const AX_SUCCESS: i32 = 0;
    const AX_VALUE_CF_RANGE: u32 = 4;
    const UTF8_ENCODING: u32 = 0x0800_0100;

    let copy = |name: &std::ffi::CStr, parameter: CFTypeRef| -> Option<CFTypeRef> {
        let attribute = CFStringCreateWithCString(std::ptr::null(), name.as_ptr(), UTF8_ENCODING);
        if attribute.is_null() {
            return None;
        }
        let mut value: CFTypeRef = std::ptr::null();
        let status = if parameter.is_null() {
            AXUIElementCopyAttributeValue(focused, attribute, &mut value)
        } else {
            AXUIElementCopyParameterizedAttributeValue(focused, attribute, parameter, &mut value)
        };
        CFRelease(attribute);
        if status != AX_SUCCESS || value.is_null() {
            if !value.is_null() {
                CFRelease(value);
            }
            return None;
        }
        Some(value)
    };

    let Some(range_value) = copy(c"AXSelectedTextRange", std::ptr::null()) else {
        return CaretContext::Unavailable;
    };
    let mut range = CFRange {
        location: -1,
        length: -1,
    };
    let read = CFGetTypeID(range_value) == AXValueGetTypeID()
        && AXValueGetType(range_value) == AX_VALUE_CF_RANGE
        && AXValueGetValue(
            range_value,
            AX_VALUE_CF_RANGE,
            (&mut range as *mut CFRange).cast(),
        );
    CFRelease(range_value);
    if !read || range.location < 0 || range.length < 0 {
        return CaretContext::Unavailable;
    }
    if range.location == 0 {
        return CaretContext::StartOfField;
    }

    let before = CFRange {
        location: range.location - 1,
        length: 1,
    };
    let parameter = AXValueCreate(AX_VALUE_CF_RANGE, (&before as *const CFRange).cast());
    if parameter.is_null() {
        return CaretContext::Unavailable;
    }
    let string = copy(c"AXStringForRange", parameter);
    CFRelease(parameter);
    let Some(string) = string else {
        return CaretContext::Unavailable;
    };
    let unit = (CFGetTypeID(string) == CFStringGetTypeID() && CFStringGetLength(string) == 1)
        .then(|| CFStringGetCharacterAtIndex(string, 0));
    CFRelease(string);
    match unit.and_then(|unit| char::from_u32(u32::from(unit))) {
        Some(c) => CaretContext::After(c),
        None => CaretContext::Unavailable,
    }
}

#[cfg(target_os = "macos")]
fn focused_role_osascript() -> Result<String, String> {
    // `missing value` (AppleScript's null) is returned when there is no focused
    // element; we map both that and the empty string to Unknown below.
    let script = r#"tell application "System Events"
    set frontApp to first process whose frontmost is true
    try
        set focused to value of attribute "AXFocusedUIElement" of frontApp
        return role of focused
    on error
        return ""
    end try
end tell"#;

    let output = run_osascript_with_timeout(script)?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("osascript failed: {}", stderr.trim()));
    }

    Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
}

/// Non-macOS platforms have no AX focus concept; never skip the paste here.
#[cfg(not(target_os = "macos"))]
fn focused_field_state_reading(_caret: Option<&mut CaretContext>) -> FocusedFieldState {
    FocusedFieldState::Unknown
}

/// Map an AX role string (as emitted by `focused_field_state`'s osascript) to a
/// `FocusedFieldState`. Pure, so it is exercised directly by unit tests.
///
/// Policy is a DENYLIST, not an allowlist:
/// - Empty / `missing value` result ("no focused element / query failed") →
///   `Unknown` (allow paste).
/// - A recognised editable role → `Editable` (allow paste).
/// - A role on the confirmed non-editable desktop denylist
///   (`is_non_editable_desktop_role`) → `NonEditable` (skip paste). This is the
///   ONLY state that suppresses the paste.
/// - Any other non-empty role — including `AXGroup`, `AXWebArea`, and any
///   unrecognised / future role — → `Unknown` (allow paste). This keeps
///   web/Electron contenteditable chat boxes working, since they surface as
///   those roles across Chromium/WebKit versions.
///
/// Only invoked from the macOS `focused_field_state`; on other platforms it is
/// reached solely via unit tests, so suppress the dead-code lint there.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn classify_focused_role(role: &str) -> FocusedFieldState {
    let role = role.trim();
    if role.is_empty() || role == "missing value" {
        return FocusedFieldState::Unknown;
    }
    if role == "AXSecureTextField" {
        FocusedFieldState::Secure
    } else if is_editable_text_role(role) {
        FocusedFieldState::Editable
    } else if is_non_editable_desktop_role(role) {
        FocusedFieldState::NonEditable
    } else {
        // Unrecognised role (incl. AXGroup / AXWebArea / future roles): bias
        // toward allowing the paste so we never break a focused field.
        FocusedFieldState::Unknown
    }
}

/// Check if accessibility permission is granted (macOS)
#[cfg(target_os = "macos")]
pub fn is_accessibility_enabled() -> bool {
    extern "C" {
        fn AXIsProcessTrusted() -> bool;
    }
    unsafe { AXIsProcessTrusted() }
}

#[cfg(target_os = "linux")]
pub fn is_accessibility_enabled() -> bool {
    false
}

#[cfg(test)]
mod focus_tests {
    use super::*;
    use crate::frontmost::{
        VerificationEvidence, VerificationOutcome, VerificationSource, WindowRelation,
    };
    use std::cell::Cell;

    fn verification(outcome: VerificationOutcome) -> VerificationEvidence {
        VerificationEvidence {
            outcome,
            source: VerificationSource::Native,
            retry_count: 0,
            elapsed_ms: 0,
            same_application: outcome == VerificationOutcome::Verified,
            same_process: outcome == VerificationOutcome::Verified,
            same_process_instance: outcome == VerificationOutcome::Verified,
            window_relation: WindowRelation::Unknown,
            activation_changed: false,
            space_changed: false,
            current_is_self: false,
            ownership_current: true,
        }
    }

    #[test]
    fn subrole_status_and_timeout_are_attributed_to_initial_and_retry_queries() {
        for retry in [false, true] {
            let timing = dt::DeliveryTiming::new(Instant::now());
            let _scope = timing.bind();
            dt::record(|r| r.native_paste_retry_count = u8::from(retry));
            record_focus_ax_status(0); // successful AXRole
            let mut subrole = FocusSubroleDiagnostics::default();
            subrole.observe(-25204); // AXSubrole timed out

            // Subrole evidence must stay local until the existing completion
            // update, for either the initial or retry query.
            let before_completion = timing.snapshot();
            let query = if retry {
                &before_completion.retry_focus_query
            } else {
                &before_completion.focus_query
            };
            assert_eq!(query.ax_status, M::measured(0));
            assert!(!query.timed_out);
            record_focus_query_completion(retry, FocusedFieldState::Editable, &subrole);
            let record = timing.snapshot();
            let (query, other) = if retry {
                (&record.retry_focus_query, &record.focus_query)
            } else {
                (&record.focus_query, &record.retry_focus_query)
            };
            assert_eq!(query.ax_status, M::measured(-25204));
            assert!(query.timed_out);
            assert!(other.ax_status.value().is_none());
            assert!(!other.timed_out);
            // A later status cannot erase observed timeout evidence.
            subrole.observe(0);
            record_focus_query_completion(retry, FocusedFieldState::Editable, &subrole);
            let record = timing.close();
            let query = if retry {
                &record.retry_focus_query
            } else {
                &record.focus_query
            };
            assert_eq!(query.ax_status, M::measured(0));
            assert!(query.timed_out);
        }
    }
    #[test]
    fn attribution_retains_each_verifier_on_refusal() {
        for refused_at in 0..3 {
            let timing = dt::DeliveryTiming::new(Instant::now());
            let _scope = timing.bind();
            let mut call = 0;
            let result = first_paste_preflight(
                || {
                    let mut e = verification(if call == refused_at {
                        VerificationOutcome::DifferentProcess
                    } else {
                        VerificationOutcome::Verified
                    });
                    e.retry_count = call as u64;
                    call += 1;
                    e
                },
                || FocusedFieldState::Editable,
                |_| Ok(Some(7)),
                |_| true,
            )
            .unwrap();
            assert!(matches!(
                result,
                FirstPastePreflight::Refused {
                    reason: ClipboardOnlyReason::TargetChanged,
                    ..
                }
            ));
            let record = timing.close();
            for index in 0..3 {
                let entry = &record.target_verification[index];
                if index <= refused_at {
                    assert!(entry.elapsed_us.value().is_some());
                    assert_eq!(entry.lookup_retry_count, M::measured(index as u64));
                } else {
                    assert!(entry.elapsed_us.value().is_none());
                }
            }
            assert!(record.to_post_us.value().is_none());
        }
    }
    #[test]
    fn refused_native_retry_is_counted_and_has_independent_target_evidence() {
        let timing = dt::DeliveryTiming::new(Instant::now());
        let _scope = timing.bind();
        wait_for_native_retry(|| {});
        let (outcome, _) = retry_paste_if_safe(
            || FocusedFieldState::Editable,
            || verification(VerificationOutcome::DifferentProcess),
            || true,
            || panic!("refused retry must not post"),
            None,
        );
        assert_eq!(
            outcome,
            InjectionOutcome::ClipboardOnly(ClipboardOnlyReason::TargetChanged)
        );
        let record = timing.close();
        assert_eq!(record.native_paste_retry_count, 1);
        assert!(record.retry_wait_us.value().is_some());
        assert_eq!(
            record.retry_target_verification.outcome,
            M::measured(VerificationOutcome::DifferentProcess)
        );
        assert!(record.native_post.outcome.value().is_none());
        assert!(record.retry_post.outcome.value().is_none());
    }
    #[test]
    fn smart_refusal_distinguishes_a_revoked_target_from_a_changed_clipboard() {
        assert_eq!(
            smart_refusal_reason(Some(7), Some(7)),
            ClipboardOnlyReason::SmartTargetUnavailable
        );
        assert_eq!(
            smart_refusal_reason(Some(7), Some(8)),
            ClipboardOnlyReason::ClipboardChanged
        );
        assert_eq!(
            smart_refusal_reason(Some(7), None),
            ClipboardOnlyReason::ClipboardChanged
        );
    }

    #[test]
    fn expired_and_cancelled_entry_are_outcomes_without_clipboard_access() {
        for (attempt, expected) in [
            (
                PasteAttempt::new(std::time::Duration::ZERO, 1),
                AttemptStop::Expired,
            ),
            (
                PasteAttempt::new(std::time::Duration::from_secs(1), 1),
                AttemptStop::Cancelled,
            ),
        ] {
            if expected == AttemptStop::Cancelled {
                attempt.cancel();
            }
            let result = inject_with_destination_authorized(
                "synthetic fixture",
                true,
                0,
                &crate::frontmost::DeliveryTargetSnapshot::Incomplete,
                &crate::smart_destination::Snapshot::Disabled,
                &InsertionPolicy::new(SpacingPolicy::Prose, None),
                Some(&attempt),
            )
            .unwrap();
            assert_eq!(result.outcome, InjectionOutcome::Stopped(expected));
            assert_eq!(result.outcome.code(), expected.code());
        }
    }

    #[test]
    fn cancelled_post_is_neither_target_change_nor_clipboard_failure() {
        assert_eq!(
            post_decision_outcome(PostDecision::Stopped(AttemptStop::Cancelled), || true),
            InjectionOutcome::Stopped(AttemptStop::Cancelled)
        );
        let result =
            resolved_injection(Err(InjectionError::Stopped(AttemptStop::Expired))).unwrap();
        assert_eq!(
            result.outcome,
            InjectionOutcome::Stopped(AttemptStop::Expired)
        );
        assert!(resolved_injection(Err(InjectionError::ClipboardWrite(
            "synthetic failure".into()
        )))
        .is_err());
    }

    #[test]
    fn cancellation_during_real_preflight_validation_prevents_clipboard_write() {
        let attempt = PasteAttempt::new(std::time::Duration::from_secs(1), 1);
        let writes = Cell::new(0);
        let result = first_paste_preflight(
            || verification(VerificationOutcome::Verified),
            || {
                attempt.cancel();
                FocusedFieldState::Editable
            },
            |_| {
                attempt
                    .mutate(|| {
                        writes.set(writes.get() + 1);
                        Some(7)
                    })
                    .map_err(InjectionError::Stopped)
            },
            |_| true,
        );
        assert!(result.is_err());
        assert_eq!(writes.get(), 0);
    }

    #[test]
    fn cancellation_during_real_retry_validation_prevents_key_post() {
        let attempt = PasteAttempt::new(std::time::Duration::from_secs(1), 1);
        let (outcome, _) = retry_paste_if_safe(
            || {
                attempt.cancel();
                FocusedFieldState::Editable
            },
            || verification(VerificationOutcome::Verified),
            || true,
            || Ok(attempt.post(|| true, || panic!("cancelled retry posted"))),
            Some(&attempt),
        );
        assert_ne!(outcome, InjectionOutcome::AutoPasted);
    }

    #[test]
    fn first_preflight_catches_target_switch_during_ax_and_writes_clipboard_once() {
        let mut verifications = std::collections::VecDeque::from([
            verification(VerificationOutcome::Verified),
            verification(VerificationOutcome::DifferentApplication),
        ]);
        let writes = Cell::new(0);
        let result = first_paste_preflight(
            || verifications.pop_front().expect("bounded verification"),
            || FocusedFieldState::NonEditable,
            |_| {
                writes.set(writes.get() + 1);
                Ok(Some(7))
            },
            |token| token == PasteboardChangeToken(7),
        )
        .expect("preflight result");

        match result {
            FirstPastePreflight::Refused {
                reason,
                verification,
            } => {
                assert_eq!(reason, ClipboardOnlyReason::TargetChanged);
                assert_eq!(
                    verification.outcome,
                    VerificationOutcome::DifferentApplication
                );
            }
            FirstPastePreflight::Ready { .. } => panic!("target switch must not become ready"),
        }
        assert_eq!(writes.get(), 1);
        assert!(verifications.is_empty());
    }

    #[test]
    fn early_preflight_refusal_reports_changed_clipboard_as_unconfirmed() {
        let writes = Cell::new(0);
        let result = first_paste_preflight(
            || verification(VerificationOutcome::DifferentApplication),
            || panic!("initial target refusal must not query focused state"),
            |_| {
                writes.set(writes.get() + 1);
                Ok(Some(13))
            },
            |_| false,
        )
        .expect("preflight result");

        assert!(matches!(
            result,
            FirstPastePreflight::Refused {
                reason: ClipboardOnlyReason::ClipboardChanged,
                ..
            }
        ));
        assert_eq!(writes.get(), 1);
    }

    #[test]
    fn first_preflight_allows_same_identity_in_a_different_window() {
        let verify_calls = Cell::new(0);
        let writes = Cell::new(0);
        let result = first_paste_preflight(
            || {
                verify_calls.set(verify_calls.get() + 1);
                let mut evidence = verification(VerificationOutcome::Verified);
                evidence.window_relation = WindowRelation::Different;
                evidence
            },
            || FocusedFieldState::Editable,
            |_| {
                writes.set(writes.get() + 1);
                Ok(Some(7))
            },
            |token| token == PasteboardChangeToken(7),
        )
        .expect("preflight result");

        match result {
            FirstPastePreflight::Ready {
                verification,
                pasteboard_change,
            } => {
                assert!(verification.verified());
                assert_eq!(verification.window_relation, WindowRelation::Different);
                assert!(pasteboard_change == PasteboardChangeToken(7));
            }
            FirstPastePreflight::Refused { .. } => {
                panic!("same process in another window remains eligible")
            }
        }
        assert_eq!(verify_calls.get(), 3);
        assert_eq!(writes.get(), 1);
    }

    #[test]
    fn first_preflight_catches_target_switch_during_clipboard_write() {
        let mut verifications = std::collections::VecDeque::from([
            verification(VerificationOutcome::Verified),
            verification(VerificationOutcome::Verified),
            verification(VerificationOutcome::DifferentApplication),
        ]);
        let result = first_paste_preflight(
            || verifications.pop_front().expect("bounded verification"),
            || FocusedFieldState::Editable,
            |_| Ok(Some(9)),
            |token| token == PasteboardChangeToken(9),
        )
        .expect("preflight result");

        assert!(matches!(
            result,
            FirstPastePreflight::Refused {
                reason: ClipboardOnlyReason::TargetChanged,
                ..
            }
        ));
        assert!(verifications.is_empty());
    }

    #[test]
    fn first_preflight_prioritizes_changed_clipboard_after_final_verification() {
        let mut verifications = std::collections::VecDeque::from([
            verification(VerificationOutcome::Verified),
            verification(VerificationOutcome::Verified),
            verification(VerificationOutcome::DifferentApplication),
        ]);
        let result = first_paste_preflight(
            || verifications.pop_front().expect("bounded verification"),
            || FocusedFieldState::Editable,
            |_| Ok(Some(11)),
            |_| false,
        )
        .expect("preflight result");

        assert!(matches!(
            result,
            FirstPastePreflight::Refused {
                reason: ClipboardOnlyReason::ClipboardChanged,
                ..
            }
        ));
    }

    /// Only the write that precedes the key post may carry the insertion
    /// separator; every refusal leaves the bare transcript on the clipboard.
    #[test]
    fn only_the_ready_write_is_a_paste_write() {
        let run = |verifications: Vec<VerificationOutcome>, focus: FocusedFieldState| {
            let mut verifications = std::collections::VecDeque::from(verifications);
            let mut writes = Vec::new();
            let result = first_paste_preflight(
                || verification(verifications.pop_front().expect("bounded verification")),
                || focus,
                |write| {
                    writes.push(write);
                    Ok(Some(5))
                },
                |token| token == PasteboardChangeToken(5),
            )
            .expect("preflight result");
            (matches!(result, FirstPastePreflight::Ready { .. }), writes)
        };
        use VerificationOutcome::{DifferentApplication as Moved, Verified as Ok_};

        assert_eq!(
            run(vec![Ok_, Ok_, Ok_], FocusedFieldState::Editable),
            (true, vec![ClipboardWrite::Paste])
        );
        assert_eq!(
            run(vec![Moved], FocusedFieldState::Editable),
            (false, vec![ClipboardWrite::Refusal])
        );
        assert_eq!(
            run(vec![Ok_, Moved], FocusedFieldState::Editable),
            (false, vec![ClipboardWrite::Refusal])
        );
        assert_eq!(
            run(vec![Ok_, Ok_], FocusedFieldState::NonEditable),
            (false, vec![ClipboardWrite::Refusal])
        );
    }

    #[test]
    fn paste_write_joins_and_lowercases_while_refusal_stays_bare() {
        use crate::insertion_spacing::ProtectedWords;
        let none = ProtectedWords::default();
        let after_comma = CaretContext::After(',');
        let text = "We will move the picnic indoors.";
        assert_eq!(
            clipboard_text(
                ClipboardWrite::Paste,
                SpacingPolicy::Prose,
                &none,
                after_comma,
                text
            ),
            " we will move the picnic indoors."
        );
        assert_eq!(
            clipboard_text(
                ClipboardWrite::Refusal,
                SpacingPolicy::Prose,
                &none,
                after_comma,
                text
            ),
            text
        );
        assert_eq!(
            clipboard_text(
                ClipboardWrite::Paste,
                SpacingPolicy::Off,
                &none,
                after_comma,
                text
            ),
            text
        );
        assert_eq!(
            clipboard_text(
                ClipboardWrite::Paste,
                SpacingPolicy::Prose,
                &none,
                CaretContext::Unavailable,
                text
            ),
            text
        );
        let protected = ProtectedWords::from_vocabulary(Some("We"));
        assert_eq!(
            clipboard_text(
                ClipboardWrite::Paste,
                SpacingPolicy::Prose,
                &protected,
                after_comma,
                text
            ),
            format!(" {text}")
        );
        // A terminal delivery target turns the whole join off.
        assert_eq!(
            SpacingPolicy::Prose.for_bundle(Some("com.apple.Terminal")),
            SpacingPolicy::Off
        );
    }

    #[test]
    fn paste_retry_checks_generation_then_refuses_target_mismatch_without_posting() {
        let clipboard_reads = Cell::new(0);
        let paste_posts = Cell::new(0);
        let (outcome, evidence) = retry_paste_if_safe(
            || FocusedFieldState::Editable,
            || verification(VerificationOutcome::DifferentApplication),
            || {
                clipboard_reads.set(clipboard_reads.get() + 1);
                true
            },
            || {
                paste_posts.set(paste_posts.get() + 1);
                Ok(PostDecision::Posted)
            },
            None,
        );

        assert_eq!(
            outcome,
            InjectionOutcome::ClipboardOnly(ClipboardOnlyReason::TargetChanged)
        );
        assert_eq!(evidence.outcome, VerificationOutcome::DifferentApplication);
        assert_eq!(clipboard_reads.get(), 1);
        assert_eq!(paste_posts.get(), 0);
    }

    #[test]
    fn paste_retry_refuses_changed_clipboard_without_overwriting_or_posting() {
        let paste_posts = Cell::new(0);
        let (outcome, evidence) = retry_paste_if_safe(
            || FocusedFieldState::Editable,
            || verification(VerificationOutcome::Verified),
            || false,
            || {
                paste_posts.set(paste_posts.get() + 1);
                Ok(PostDecision::Posted)
            },
            None,
        );

        assert_eq!(
            outcome,
            InjectionOutcome::ClipboardOnly(ClipboardOnlyReason::ClipboardChanged)
        );
        assert!(evidence.verified());
        assert_eq!(paste_posts.get(), 0);
    }

    #[test]
    fn paste_retry_posts_only_after_verified_target_and_equal_clipboard() {
        let paste_posts = Cell::new(0);
        let (outcome, evidence) = retry_paste_if_safe(
            || FocusedFieldState::Editable,
            || verification(VerificationOutcome::Verified),
            || true,
            || {
                paste_posts.set(paste_posts.get() + 1);
                Ok(PostDecision::Posted)
            },
            None,
        );

        assert_eq!(outcome, InjectionOutcome::AutoPasted);
        assert!(evidence.verified());
        assert_eq!(paste_posts.get(), 1);
    }

    #[test]
    fn paste_retry_rechecks_focus_and_refuses_noneditable_target() {
        let verify_calls = Cell::new(0);
        let clipboard_checks = Cell::new(0);
        let paste_posts = Cell::new(0);
        let (outcome, evidence) = retry_paste_if_safe(
            || FocusedFieldState::NonEditable,
            || {
                verify_calls.set(verify_calls.get() + 1);
                verification(VerificationOutcome::Verified)
            },
            || {
                clipboard_checks.set(clipboard_checks.get() + 1);
                true
            },
            || {
                paste_posts.set(paste_posts.get() + 1);
                Ok(PostDecision::Posted)
            },
            None,
        );

        assert_eq!(
            outcome,
            InjectionOutcome::ClipboardOnly(ClipboardOnlyReason::FocusNotEditable)
        );
        assert!(evidence.verified());
        assert_eq!(verify_calls.get(), 1);
        assert_eq!(clipboard_checks.get(), 1);
        assert_eq!(paste_posts.get(), 0);
    }

    #[test]
    fn editable_roles_are_editable() {
        for role in [
            "AXTextField",
            "AXTextArea",
            "AXComboBox",
            "AXSearchField",
            "AXSecureTextField",
            "AXTokenField",
        ] {
            assert!(is_editable_text_role(role), "{} should be editable", role);
        }
    }

    #[test]
    fn non_editable_roles_are_not_editable() {
        for role in [
            "AXButton",
            "AXImage",
            "AXStaticText",
            "AXMenuItem",
            "AXCheckBox",
            "AXRadioButton",
            "AXLink",
            "AXScrollArea",
            "AXList",
            "AXGroup",
            "AXWindow",
            "AXSlider",
            "AXTable",
        ] {
            assert!(
                !is_editable_text_role(role),
                "{} should not be editable",
                role
            );
        }
    }

    #[test]
    fn caret_is_read_only_for_plain_text_controls() {
        for role in ["AXTextField", "AXTextArea", "AXComboBox", "AXSearchField"] {
            assert!(is_caret_readable_role(role), "{role}");
        }
        for role in [
            "AXSecureTextField",
            "AXTokenField",
            "AXWebArea",
            "AXGroup",
            "AXButton",
            "",
        ] {
            assert!(!is_caret_readable_role(role), "{role}");
        }
    }

    #[test]
    fn unknown_or_empty_role_is_not_editable() {
        assert!(!is_editable_text_role(""));
        assert!(!is_editable_text_role("missing value"));
        assert!(!is_editable_text_role("AXSomethingNew"));
    }

    #[test]
    fn role_matching_ignores_surrounding_whitespace() {
        assert!(is_editable_text_role("  AXTextField  "));
        assert!(is_editable_text_role("AXTextArea\n"));
        assert!(!is_editable_text_role("  AXButton  "));
    }

    #[test]
    fn role_matching_is_case_sensitive() {
        // System Events reports the canonical AX casing; anything else is
        // treated conservatively as non-editable.
        assert!(!is_editable_text_role("axtextfield"));
        assert!(!is_editable_text_role("AXTEXTFIELD"));
    }

    #[test]
    fn classify_empty_or_missing_is_unknown() {
        assert_eq!(classify_focused_role(""), FocusedFieldState::Unknown);
        assert_eq!(classify_focused_role("   "), FocusedFieldState::Unknown);
        assert_eq!(
            classify_focused_role("missing value"),
            FocusedFieldState::Unknown
        );
    }

    #[test]
    fn classify_editable_role_is_editable() {
        assert_eq!(
            classify_focused_role("AXTextField"),
            FocusedFieldState::Editable
        );
        assert_eq!(
            classify_focused_role("AXTextArea\n"),
            FocusedFieldState::Editable
        );
        assert_eq!(
            classify_focused_role("AXSearchField"),
            FocusedFieldState::Editable
        );
    }

    #[test]
    fn denylist_roles_are_non_editable() {
        // The confirmed desktop / no-text-field roles (bug #195) are the ONLY
        // roles that suppress the paste.
        for role in [
            "AXImage",
            "AXScrollArea",
            "AXList",
            "AXButton",
            "AXStaticText",
            "AXTable",
            "AXOutline",
            "AXBrowser",
        ] {
            assert!(
                is_non_editable_desktop_role(role),
                "{} should be on the non-editable denylist",
                role
            );
            assert_eq!(
                classify_focused_role(role),
                FocusedFieldState::NonEditable,
                "{} should classify as NonEditable",
                role
            );
        }
    }

    #[test]
    fn denylist_matching_ignores_whitespace_and_is_case_sensitive() {
        assert!(is_non_editable_desktop_role("  AXButton  "));
        assert!(is_non_editable_desktop_role("AXImage\n"));
        // System Events reports canonical AX casing; anything else is not denied.
        assert!(!is_non_editable_desktop_role("axbutton"));
        assert!(!is_non_editable_desktop_role("AXBUTTON"));
    }

    #[test]
    fn non_editable_verdict_is_kept_only_for_a_finder_delivery_target() {
        assert_eq!(
            scope_non_editable_to_finder(FocusedFieldState::NonEditable, true),
            FocusedFieldState::NonEditable
        );
        // Web-backed editors outside Finder (e.g. Muse reporting a denylisted
        // role for its input) must fail open.
        assert_eq!(
            scope_non_editable_to_finder(FocusedFieldState::NonEditable, false),
            FocusedFieldState::Unknown
        );
        for state in [FocusedFieldState::Editable, FocusedFieldState::Unknown] {
            for target_is_finder in [true, false] {
                assert_eq!(scope_non_editable_to_finder(state, target_is_finder), state);
            }
        }
    }

    #[test]
    fn only_a_complete_finder_delivery_target_counts_as_finder() {
        use crate::frontmost::{
            AppTransitionSnapshot, DeliveryTargetIdentity, DeliveryTargetSnapshot,
            ProcessInstanceToken,
        };
        let target = |bundle_id: &str| {
            DeliveryTargetSnapshot::Complete(DeliveryTargetIdentity {
                bundle_id: bundle_id.to_string(),
                process_id: 42,
                process_instance: ProcessInstanceToken::for_test(1),
                window_token: None,
                transitions: AppTransitionSnapshot {
                    activation_generation: 0,
                    space_generation: 0,
                },
            })
        };
        assert!(delivery_target_is_finder(&target("com.apple.finder")));
        assert!(!delivery_target_is_finder(&target("com.meta.endo")));
        assert!(!delivery_target_is_finder(
            &DeliveryTargetSnapshot::Incomplete
        ));
        assert!(!delivery_target_is_finder(
            &DeliveryTargetSnapshot::SelfTarget
        ));
    }

    #[test]
    fn unrecognised_role_is_unknown_and_allows_paste() {
        // Policy is a DENYLIST: any non-empty role that is neither a recognised
        // editable role nor on the desktop denylist must map to Unknown (allow
        // paste). A previously-unseen/future role must never suppress the paste.
        assert_eq!(
            classify_focused_role("AXUnknownFutureRole"),
            FocusedFieldState::Unknown
        );
    }

    #[test]
    fn contenteditable_web_roles_allow_paste() {
        // Web/Electron contenteditable chat boxes (Slack, Discord, Notion,
        // Gmail, Teams, WhatsApp Web) surface as these roles across
        // Chromium/WebKit versions. They are NOT on the denylist, so they must
        // classify as Unknown (allow paste) — never NonEditable.
        for role in ["AXGroup", "AXWebArea", "AXUnknown"] {
            assert!(
                !is_non_editable_desktop_role(role),
                "{} must not be on the denylist",
                role
            );
            assert_eq!(
                classify_focused_role(role),
                FocusedFieldState::Unknown,
                "{} should allow paste (Unknown)",
                role
            );
        }
    }

    #[test]
    fn editable_roles_classify_as_editable_and_allow_paste() {
        // Representative editable controls take priority over the denylist and
        // permit the paste.
        for role in ["AXTextField", "AXTextArea", "AXComboBox"] {
            assert_eq!(
                classify_focused_role(role),
                FocusedFieldState::Editable,
                "{} should classify as Editable",
                role
            );
        }
    }

    #[test]
    fn secure_fields_paste_normally_but_the_smart_fallback_refuses_them() {
        let secure = classify_focused_role("AXSecureTextField");
        assert_eq!(secure, FocusedFieldState::Secure);
        // Normal auto-paste is unchanged: a secure field is editable.
        assert_eq!(
            secure_field_policy(scope_non_editable_to_finder(secure, false), false),
            FocusedFieldState::Editable
        );
        // The Smart destination fallback refuses it before preflight.
        assert_eq!(
            secure_field_policy(scope_non_editable_to_finder(secure, false), true),
            FocusedFieldState::NonEditable
        );
        for state in [
            FocusedFieldState::Editable,
            FocusedFieldState::Unknown,
            FocusedFieldState::NonEditable,
        ] {
            assert_eq!(secure_field_policy(state, true), state);
        }
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn native_paste_events_can_be_constructed() {
        let (key_down, key_up) =
            create_native_paste_events().expect("CoreGraphics should construct Cmd+V events");
        assert_eq!(
            key_down.get_flags(),
            core_graphics::event::CGEventFlags::CGEventFlagCommand
        );
        assert_eq!(
            key_up.get_flags(),
            core_graphics::event::CGEventFlags::CGEventFlagCommand
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn native_focus_query_returns_an_ax_role_when_trusted() {
        if !is_accessibility_enabled() {
            return;
        }

        if let Ok(role) = focused_role_native(&mut FocusSubroleDiagnostics::default(), None) {
            assert!(role.starts_with("AX"), "unexpected AX role: {}", role);
        }
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn ax_timeout_detection_matches_cannot_complete_only() {
        assert!(is_native_ax_timeout(
            "AX focused-element query returned -25204"
        ));
        assert!(!is_native_ax_timeout("AX role query returned -25205"));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn ax_no_value_detection_matches_no_value_only() {
        assert!(is_native_ax_no_value(
            "AX focused-element query returned -25212"
        ));
        assert!(!is_native_ax_no_value(
            "AX focused-element query returned -25204"
        ));
        assert!(!is_native_ax_no_value("AX role query returned -25205"));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn ax_no_value_bypasses_osascript_except_for_finder_or_unknown_target() {
        let error = "AX focused-element query returned -25212";
        assert!(should_bypass_osascript_for_no_value(error, Some(false)));
        assert!(!should_bypass_osascript_for_no_value(error, Some(true)));
        assert!(!should_bypass_osascript_for_no_value(error, None));
        assert!(!should_bypass_osascript_for_no_value(
            "AX role query returned -25205",
            Some(false)
        ));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn osascript_runner_captures_output() {
        let output =
            run_osascript_with_deadline(r#"return "ready""#, std::time::Duration::from_secs(30))
                .expect("short AppleScript should complete");
        assert!(output.status.success());
        assert_eq!(String::from_utf8_lossy(&output.stdout).trim(), "ready");
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn osascript_runner_terminates_after_deadline() {
        let started = Instant::now();
        // Uses the production deadline. The slack covers a slow spawn on a
        // loaded runner; without the kill this would take the full 30 s delay.
        let error = run_osascript_with_timeout("delay 30")
            .expect_err("slow AppleScript should be terminated");
        assert!(error.contains("timed out after 250ms"));
        assert!(started.elapsed() < std::time::Duration::from_secs(10));
    }
}

/// Trigger the macOS accessibility permission prompt.
/// Registers the app in System Settings > Privacy & Security > Accessibility
/// and shows the system dialog. Returns current trust status.
#[cfg(target_os = "macos")]
pub fn request_accessibility_prompt() -> bool {
    use std::ffi::c_void;

    #[repr(C)]
    struct Opaque([u8; 0]);

    extern "C" {
        fn AXIsProcessTrustedWithOptions(options: *const c_void) -> bool;
        static kAXTrustedCheckOptionPrompt: *const c_void;
        static kCFBooleanTrue: *const c_void;
        static kCFTypeDictionaryKeyCallBacks: Opaque;
        static kCFTypeDictionaryValueCallBacks: Opaque;
        fn CFDictionaryCreate(
            allocator: *const c_void,
            keys: *const *const c_void,
            values: *const *const c_void,
            num_values: isize,
            key_callbacks: *const c_void,
            value_callbacks: *const c_void,
        ) -> *const c_void;
        fn CFRelease(cf: *const c_void);
    }

    unsafe {
        let keys = [kAXTrustedCheckOptionPrompt];
        let values = [kCFBooleanTrue];
        let dict = CFDictionaryCreate(
            std::ptr::null(),
            keys.as_ptr(),
            values.as_ptr(),
            1,
            &kCFTypeDictionaryKeyCallBacks as *const Opaque as *const c_void,
            &kCFTypeDictionaryValueCallBacks as *const Opaque as *const c_void,
        );
        if dict.is_null() {
            return false;
        }
        let trusted = AXIsProcessTrustedWithOptions(dict);
        CFRelease(dict);
        trusted
    }
}

#[cfg(test)]
mod caption_tests {
    use super::*;

    #[test]
    fn write_caption_to_writes_valid_json() {
        let tmp = std::env::temp_dir().join(format!("murmur-cap-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();
        assert!(write_caption_to(&tmp, "hello world"));
        let raw = std::fs::read_to_string(tmp.join("latest-caption.json")).unwrap();
        let v: serde_json::Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(v["text"], "hello world");
        assert!(v["timestamp"].as_u64().unwrap() > 0);
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn write_caption_to_skips_empty() {
        let tmp = std::env::temp_dir().join(format!("murmur-cap-empty-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();
        assert!(!write_caption_to(&tmp, "   "));
        assert!(!tmp.join("latest-caption.json").exists());
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// The caption is a verbatim record of speech, so the mode is part of the
    /// contract, not an implementation detail. Asserted on the real file after
    /// the rename because that is what another account could open.
    #[cfg(unix)]
    #[test]
    fn write_caption_to_is_owner_only() {
        use std::os::unix::fs::PermissionsExt;
        let tmp = std::env::temp_dir().join(format!("murmur-cap-mode-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();
        assert!(write_caption_to(&tmp, "spoken secret"));
        let mode = std::fs::metadata(tmp.join("latest-caption.json"))
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(
            mode & 0o777,
            0o600,
            "caption must not be group/world readable"
        );
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// Repeat writes must keep working, and must not litter. Temp names carry
    /// a per-write counter now, so a leftover from a crashed run no longer
    /// collides -- but any temp that *is* left behind holds the same verbatim
    /// speech as the caption, so none may survive a successful write.
    #[test]
    fn write_caption_to_leaves_no_temp_behind() {
        let dir = std::env::temp_dir().join(format!("murmur-cap-stale-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let stale = dir.join(format!("latest-caption.json.tmp.{}", std::process::id()));
        std::fs::write(&stale, b"junk").unwrap();
        assert!(write_caption_to(&dir, "first"));
        assert!(write_caption_to(&dir, "second"));
        let temps: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .filter(|e| {
                e.file_name()
                    .to_str()
                    .map(|n| n.starts_with("latest-caption.json.tmp."))
                    .unwrap_or(false)
            })
            .collect();
        // The pre-existing junk file is the only temp allowed to survive: it
        // was never ours, and clearing it is `remove_mirrored_caption`'s job.
        assert_eq!(temps.len(), 1);
        assert_eq!(temps[0].path(), stale);
        let raw = std::fs::read_to_string(dir.join("latest-caption.json")).unwrap();
        let v: serde_json::Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(v["text"], "second");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Switching the setting off must not leave the last thing the user said
    /// sitting on disk -- including any orphaned temp, which holds the same
    /// speech as the caption itself.
    #[test]
    fn remove_caption_clears_the_file_and_any_temp() {
        let dir = std::env::temp_dir().join(format!("murmur-cap-rm-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        assert!(write_caption_to(&dir, "what I said"));
        let orphan = dir.join("latest-caption.json.tmp.999.0");
        std::fs::write(&orphan, b"leftover speech").unwrap();
        remove_caption_in(&dir);
        assert!(!dir.join("latest-caption.json").exists());
        assert!(!orphan.exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn remove_caption_on_a_missing_directory_is_harmless() {
        let dir = std::env::temp_dir().join(format!("murmur-cap-none-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        remove_caption_in(&dir);
    }
}
