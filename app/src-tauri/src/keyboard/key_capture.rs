//! Press-to-set key recording for Settings.
//!
//! While a capture is active the shared rdev callback hands every event here
//! and nothing else sees it: no dictation detector, Paste Last chord or
//! Escape cancel. The result travels to the webview as `key-capture`; the
//! keys pressed along the way are never logged.

use super::key_ids::{
    is_capture_modifier, key_id, trigger_verdict, ModifierClasses, PasteLastCombo, Refusal,
};
use crate::MutexExt;
use rdev::{EventType, Key};
use serde::Serialize;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// The Globe companion keycode macOS posts after an Fn edge.
const GLOBE_COMPANION: Key = Key::Unknown(179);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum CaptureKind {
    /// One key that starts dictation.
    Trigger,
    /// A Paste Last chord.
    Shortcut,
}

impl CaptureKind {
    pub(crate) fn from_wire(kind: &str) -> Option<Self> {
        match kind {
            "trigger" => Some(Self::Trigger),
            "shortcut" => Some(Self::Shortcut),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum CaptureOutcome {
    Key(String),
    Refused(Refusal),
    Cancelled,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum CaptureStep {
    /// Consume the event without telling the webview anything.
    Ignore,
    /// Report the partly built key (`shift_r`, `shift+cmd+`, or empty).
    Progress(String),
    /// The capture is over.
    Done(CaptureOutcome),
}

#[derive(Debug)]
pub(crate) struct KeyCapture {
    kind: CaptureKind,
    pending: Option<Key>,
    combination: bool,
}

impl KeyCapture {
    pub(crate) fn new(kind: CaptureKind) -> Self {
        Self {
            kind,
            pending: None,
            combination: false,
        }
    }

    /// Advance on one event. `held` is the side-specific modifier state after
    /// this event (`ShortcutModifierState`'s bits).
    pub(crate) fn handle(&mut self, event: &EventType, held: u16) -> CaptureStep {
        let (key, pressed) = match *event {
            EventType::KeyPress(key) => (key, true),
            EventType::KeyRelease(key) => (key, false),
            _ => return CaptureStep::Ignore,
        };
        if key == GLOBE_COMPANION {
            return CaptureStep::Ignore;
        }
        if pressed && key == Key::Escape {
            return CaptureStep::Done(CaptureOutcome::Cancelled);
        }
        match self.kind {
            CaptureKind::Trigger => self.handle_trigger(key, pressed),
            CaptureKind::Shortcut => Self::handle_shortcut(key, pressed, held),
        }
    }

    fn handle_trigger(&mut self, key: Key, pressed: bool) -> CaptureStep {
        if is_capture_modifier(key) {
            return match (pressed, self.pending) {
                (true, None) => {
                    self.pending = Some(key);
                    CaptureStep::Progress(key_id(key).unwrap_or_default())
                }
                (true, Some(pending)) if pending == key => CaptureStep::Ignore,
                (true, Some(_)) => {
                    self.combination = true;
                    CaptureStep::Ignore
                }
                (false, Some(pending)) if pending == key => {
                    if self.combination {
                        CaptureStep::Done(CaptureOutcome::Refused(Refusal::Combination))
                    } else {
                        Self::accept_trigger(key)
                    }
                }
                (false, _) => CaptureStep::Ignore,
            };
        }
        if !pressed {
            return CaptureStep::Ignore;
        }
        match self.pending {
            // Apple keyboards need Fn held for F1–F12 and turn Fn+arrows
            // into Home/End/Page keys: Fn there is a layer, not a chord.
            Some(Key::Function) if !self.combination => Self::accept_trigger(key),
            Some(_) => CaptureStep::Done(CaptureOutcome::Refused(Refusal::Combination)),
            None => Self::accept_trigger(key),
        }
    }

    fn accept_trigger(key: Key) -> CaptureStep {
        CaptureStep::Done(match trigger_verdict(key) {
            Ok(()) => match key_id(key) {
                Some(id) => CaptureOutcome::Key(id),
                None => CaptureOutcome::Refused(Refusal::Unsupported),
            },
            Err(refusal) => CaptureOutcome::Refused(refusal),
        })
    }

    fn handle_shortcut(key: Key, pressed: bool, held: u16) -> CaptureStep {
        let mods = ModifierClasses::from_side_bits(held);
        if key == Key::Function || key == Key::CapsLock {
            return CaptureStep::Ignore;
        }
        if is_capture_modifier(key) {
            return CaptureStep::Progress(mods.prefix());
        }
        if !pressed {
            return CaptureStep::Ignore;
        }
        CaptureStep::Done(match PasteLastCombo::from_parts(mods, key) {
            Ok(combo) => CaptureOutcome::Key(combo.id()),
            Err(refusal) => CaptureOutcome::Refused(refusal),
        })
    }
}

/// `key-capture` payload.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(tag = "outcome", rename_all = "camelCase")]
pub(crate) enum KeyCapturePayload {
    Key { token: u64, id: String },
    Refused { token: u64, reason: &'static str },
    Cancelled { token: u64 },
}

impl KeyCapturePayload {
    fn new(token: u64, outcome: CaptureOutcome) -> Self {
        match outcome {
            CaptureOutcome::Key(id) => Self::Key { token, id },
            CaptureOutcome::Refused(refusal) => Self::Refused {
                token,
                reason: refusal.as_str(),
            },
            CaptureOutcome::Cancelled => Self::Cancelled { token },
        }
    }
}

/// `key-capture-progress` payload.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct KeyCaptureProgress {
    pub token: u64,
    pub partial: String,
}

/// What the listener should emit after routing one event to a capture.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum CaptureEmit {
    None,
    Progress(KeyCaptureProgress),
    Done(KeyCapturePayload),
    /// The capture had outlived its webview session and ended without
    /// consuming this event, which belongs to the dictation detectors.
    Expired(KeyCapturePayload),
}

/// A capture the webview never ended (a reload, a crash) stops owning the
/// keyboard after this long, so it can't swallow the next dictation. The
/// field itself gives up sooner.
const CAPTURE_TTL: Duration = Duration::from_secs(30);

struct ActiveCapture {
    token: u64,
    started: Instant,
    state: KeyCapture,
}

static ACTIVE: AtomicBool = AtomicBool::new(false);
static NEXT_TOKEN: AtomicU64 = AtomicU64::new(0);
static CAPTURE: Mutex<Option<ActiveCapture>> = Mutex::new(None);

/// Whether a capture owns the keyboard right now (lock-free fast path).
pub(crate) fn active() -> bool {
    ACTIVE.load(Ordering::SeqCst)
}

/// Start a capture, replacing any earlier one, and return its token.
pub(crate) fn begin(kind: CaptureKind) -> u64 {
    let token = NEXT_TOKEN.fetch_add(1, Ordering::SeqCst) + 1;
    let mut capture = CAPTURE.lock_or_recover();
    *capture = Some(ActiveCapture {
        token,
        started: Instant::now(),
        state: KeyCapture::new(kind),
    });
    ACTIVE.store(true, Ordering::SeqCst);
    token
}

/// End the capture `token`, if it is still the current one.
pub(crate) fn cancel(token: u64) {
    let mut capture = CAPTURE.lock_or_recover();
    if capture
        .as_ref()
        .is_some_and(|current| current.token == token)
    {
        *capture = None;
        ACTIVE.store(false, Ordering::SeqCst);
    }
}

/// Route one listener event to the active capture.
pub(crate) fn route(event: &EventType, held: u16) -> CaptureEmit {
    let mut capture = CAPTURE.lock_or_recover();
    let emit = route_at(&mut capture, event, held, Instant::now());
    if capture.is_none() {
        ACTIVE.store(false, Ordering::SeqCst);
    }
    emit
}

fn route_at(
    slot: &mut Option<ActiveCapture>,
    event: &EventType,
    held: u16,
    now: Instant,
) -> CaptureEmit {
    let Some(capture) = slot.as_mut() else {
        return CaptureEmit::None;
    };
    let token = capture.token;
    if now.saturating_duration_since(capture.started) >= CAPTURE_TTL {
        *slot = None;
        return CaptureEmit::Expired(KeyCapturePayload::Cancelled { token });
    }
    match capture.state.handle(event, held) {
        CaptureStep::Ignore => CaptureEmit::None,
        CaptureStep::Progress(partial) => {
            CaptureEmit::Progress(KeyCaptureProgress { token, partial })
        }
        CaptureStep::Done(outcome) => {
            *slot = None;
            CaptureEmit::Done(KeyCapturePayload::new(token, outcome))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SHIFT_L: u16 = 1 << 0;
    const ALT_L: u16 = 1 << 2;
    const CTRL_R: u16 = 1 << 5;
    const CMD_L: u16 = 1 << 6;

    fn press(key: Key) -> EventType {
        EventType::KeyPress(key)
    }

    fn release(key: Key) -> EventType {
        EventType::KeyRelease(key)
    }

    fn done(id: &str) -> CaptureStep {
        CaptureStep::Done(CaptureOutcome::Key(id.to_string()))
    }

    fn refused(refusal: Refusal) -> CaptureStep {
        CaptureStep::Done(CaptureOutcome::Refused(refusal))
    }

    #[test]
    fn a_modifier_alone_is_chosen_on_release() {
        let mut capture = KeyCapture::new(CaptureKind::Trigger);
        assert_eq!(
            capture.handle(&press(Key::ShiftRight), 1 << 1),
            CaptureStep::Progress("shift_r".into())
        );
        assert_eq!(
            capture.handle(&press(Key::ShiftRight), 1 << 1),
            CaptureStep::Ignore
        );
        assert_eq!(
            capture.handle(&release(Key::ShiftRight), 0),
            done("shift_r")
        );

        let mut capture = KeyCapture::new(CaptureKind::Trigger);
        capture.handle(&press(Key::Function), 0);
        assert_eq!(capture.handle(&release(Key::Function), 0), done("fn"));
    }

    #[test]
    fn a_modifier_with_another_key_is_a_combination() {
        let mut capture = KeyCapture::new(CaptureKind::Trigger);
        capture.handle(&press(Key::ShiftLeft), SHIFT_L);
        assert_eq!(
            capture.handle(&press(Key::KeyK), SHIFT_L),
            refused(Refusal::Combination)
        );

        let mut capture = KeyCapture::new(CaptureKind::Trigger);
        capture.handle(&press(Key::ShiftLeft), SHIFT_L);
        assert_eq!(
            capture.handle(&press(Key::MetaLeft), SHIFT_L | CMD_L),
            CaptureStep::Ignore
        );
        assert_eq!(
            capture.handle(&release(Key::MetaLeft), SHIFT_L),
            CaptureStep::Ignore
        );
        assert_eq!(
            capture.handle(&release(Key::ShiftLeft), 0),
            refused(Refusal::Combination)
        );
    }

    #[test]
    fn fn_is_a_layer_for_the_key_it_produces() {
        let mut capture = KeyCapture::new(CaptureKind::Trigger);
        capture.handle(&press(Key::Function), 0);
        assert_eq!(capture.handle(&press(Key::F5), 0), done("f5"));

        let mut capture = KeyCapture::new(CaptureKind::Trigger);
        capture.handle(&press(Key::Function), 0);
        assert_eq!(
            capture.handle(&press(Key::Unknown(115)), 0),
            done("code_115")
        );
    }

    #[test]
    fn trigger_keys_follow_the_trigger_rule() {
        for (key, step) in [
            (Key::KeyA, refused(Refusal::TypesText)),
            (Key::Space, refused(Refusal::TypesText)),
            (Key::Unknown(82), refused(Refusal::TypesText)),
            (Key::CapsLock, refused(Refusal::Unsupported)),
            (Key::Home, refused(Refusal::Unsupported)),
            (Key::F13, done("f13")),
            (Key::UpArrow, done("up")),
            (Key::Unknown(119), done("code_119")),
        ] {
            let mut capture = KeyCapture::new(CaptureKind::Trigger);
            assert_eq!(capture.handle(&press(key), 0), step, "{key:?}");
        }
    }

    #[test]
    fn escape_cancels_and_the_globe_companion_is_ignored() {
        for kind in [CaptureKind::Trigger, CaptureKind::Shortcut] {
            let mut capture = KeyCapture::new(kind);
            assert_eq!(
                capture.handle(&press(GLOBE_COMPANION), 0),
                CaptureStep::Ignore
            );
            assert_eq!(
                capture.handle(&release(GLOBE_COMPANION), 0),
                CaptureStep::Ignore
            );
            assert_eq!(
                capture.handle(&press(Key::Escape), CMD_L),
                CaptureStep::Done(CaptureOutcome::Cancelled)
            );
        }
        let mut capture = KeyCapture::new(CaptureKind::Trigger);
        capture.handle(&press(Key::Function), 0);
        assert_eq!(
            capture.handle(&press(GLOBE_COMPANION), 0),
            CaptureStep::Ignore
        );
        assert_eq!(capture.handle(&release(Key::Function), 0), done("fn"));
    }

    #[test]
    fn shortcut_capture_builds_a_chord_from_held_modifiers() {
        let mut capture = KeyCapture::new(CaptureKind::Shortcut);
        assert_eq!(
            capture.handle(&press(Key::MetaLeft), CMD_L),
            CaptureStep::Progress("cmd+".into())
        );
        assert_eq!(
            capture.handle(&press(Key::ShiftLeft), CMD_L | SHIFT_L),
            CaptureStep::Progress("shift+cmd+".into())
        );
        assert_eq!(
            capture.handle(&press(Key::Function), CMD_L | SHIFT_L),
            CaptureStep::Ignore
        );
        assert_eq!(
            capture.handle(&press(Key::KeyB), CMD_L | SHIFT_L),
            done("shift+cmd+b")
        );

        let mut capture = KeyCapture::new(CaptureKind::Shortcut);
        assert_eq!(
            capture.handle(&press(Key::KeyV), CTRL_R | ALT_L),
            done("ctrl+alt+v")
        );
    }

    #[test]
    fn shortcut_capture_refuses_unmodified_reserved_and_unnamed_keys() {
        let mut capture = KeyCapture::new(CaptureKind::Shortcut);
        assert_eq!(
            capture.handle(&press(Key::KeyV), SHIFT_L),
            refused(Refusal::NeedsModifier)
        );
        let mut capture = KeyCapture::new(CaptureKind::Shortcut);
        assert_eq!(
            capture.handle(&press(Key::KeyV), CMD_L),
            refused(Refusal::Reserved)
        );
        let mut capture = KeyCapture::new(CaptureKind::Shortcut);
        assert_eq!(
            capture.handle(&press(Key::Home), CMD_L),
            refused(Refusal::Unsupported)
        );
        let mut capture = KeyCapture::new(CaptureKind::Shortcut);
        assert_eq!(
            capture.handle(&release(Key::KeyV), CMD_L),
            CaptureStep::Ignore
        );
    }

    #[test]
    fn payloads_use_the_wire_shape() {
        assert_eq!(
            serde_json::to_value(KeyCapturePayload::new(
                7,
                CaptureOutcome::Key("shift_r".into())
            ))
            .unwrap(),
            serde_json::json!({ "outcome": "key", "token": 7, "id": "shift_r" })
        );
        assert_eq!(
            serde_json::to_value(KeyCapturePayload::new(
                8,
                CaptureOutcome::Refused(Refusal::TypesText)
            ))
            .unwrap(),
            serde_json::json!({ "outcome": "refused", "token": 8, "reason": "types_text" })
        );
        assert_eq!(
            serde_json::to_value(KeyCapturePayload::new(9, CaptureOutcome::Cancelled)).unwrap(),
            serde_json::json!({ "outcome": "cancelled", "token": 9 })
        );
        assert_eq!(
            serde_json::to_value(KeyCaptureProgress {
                token: 3,
                partial: "cmd+".into()
            })
            .unwrap(),
            serde_json::json!({ "token": 3, "partial": "cmd+" })
        );
    }

    #[test]
    fn the_global_capture_routes_until_done_and_honours_stale_cancels() {
        let token = begin(CaptureKind::Trigger);
        assert!(active());
        cancel(token.wrapping_sub(1));
        assert!(
            active(),
            "a stale token must not cancel the current capture"
        );
        assert_eq!(
            route(&press(Key::ShiftLeft), SHIFT_L),
            CaptureEmit::Progress(KeyCaptureProgress {
                token,
                partial: "shift_l".into()
            })
        );
        assert_eq!(
            route(&release(Key::ShiftLeft), 0),
            CaptureEmit::Done(KeyCapturePayload::Key {
                token,
                id: "shift_l".into()
            })
        );
        assert!(!active());
        assert_eq!(route(&press(Key::KeyA), 0), CaptureEmit::None);

        let replaced = begin(CaptureKind::Shortcut);
        let current = begin(CaptureKind::Trigger);
        assert!(current > replaced);
        cancel(replaced);
        assert!(active());
        cancel(current);
        assert!(!active());
    }

    #[test]
    fn an_abandoned_capture_expires_and_hands_the_event_back() {
        let started = Instant::now();
        let mut slot = Some(ActiveCapture {
            token: 4,
            started,
            state: KeyCapture::new(CaptureKind::Trigger),
        });
        let just_inside = started + CAPTURE_TTL - Duration::from_millis(1);
        assert_eq!(
            route_at(&mut slot, &press(Key::Function), 0, just_inside),
            CaptureEmit::Progress(KeyCaptureProgress {
                token: 4,
                partial: "fn".into()
            })
        );
        // A webview that reloaded mid-capture never cancels it: the next
        // dictation press must reach the detectors, not finish the capture.
        assert_eq!(
            route_at(&mut slot, &release(Key::Function), 0, started + CAPTURE_TTL),
            CaptureEmit::Expired(KeyCapturePayload::Cancelled { token: 4 })
        );
        assert!(slot.is_none());
        assert_eq!(
            route_at(&mut slot, &press(Key::Function), 0, started + CAPTURE_TTL),
            CaptureEmit::None
        );
    }
}
