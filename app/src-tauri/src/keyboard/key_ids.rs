//! Settings ids for physical keys, shared with `app/src/lib/settings.ts`.
//!
//! One grammar serves the dictation trigger keys and the Paste Last chord:
//! named ids for the keys rdev reports by name on macOS, plus `code_<n>` for
//! a raw virtual keycode rdev reports as `Key::Unknown(n)` (Home, End, Page
//! Up/Down, Forward Delete and the keypad arrive this way on macOS).
//!
//! Key identities here are configuration, never telemetry: callers must not
//! log the identity of a key the user pressed but did not choose.

use rdev::Key;

/// Apple's Globe key companion keycode (see `GLOBE_KEYCODE`). Never a key id:
/// macOS posts it after every Fn edge, so it cannot be chosen on its own.
const GLOBE_COMPANION_CODE: u32 = 179;

/// Raw codes that type text (ISO §, keypad digits and operators, keypad
/// Enter, JIS ¥ and _ and keypad comma). A trigger on one of them would type
/// while held, because Murmur only listens to the keyboard.
pub(crate) const TEXT_CODES: &[u32] = &[
    10, 65, 67, 69, 75, 76, 78, 81, 82, 83, 84, 85, 86, 87, 88, 89, 91, 92, 93, 94, 95,
];

/// Every named id, in the order the settings catalog documents them.
const NAMED_KEYS: &[(&str, Key)] = &[
    ("shift_l", Key::ShiftLeft),
    ("shift_r", Key::ShiftRight),
    ("alt_l", Key::Alt),
    ("alt_r", Key::AltGr),
    ("ctrl_l", Key::ControlLeft),
    ("ctrl_r", Key::ControlRight),
    ("cmd_l", Key::MetaLeft),
    ("cmd_r", Key::MetaRight),
    ("fn", Key::Function),
    ("f1", Key::F1),
    ("f2", Key::F2),
    ("f3", Key::F3),
    ("f4", Key::F4),
    ("f5", Key::F5),
    ("f6", Key::F6),
    ("f7", Key::F7),
    ("f8", Key::F8),
    ("f9", Key::F9),
    ("f10", Key::F10),
    ("f11", Key::F11),
    ("f12", Key::F12),
    ("f13", Key::F13),
    ("f14", Key::F14),
    ("f15", Key::F15),
    ("f16", Key::F16),
    ("f17", Key::F17),
    ("f18", Key::F18),
    ("f19", Key::F19),
    ("f20", Key::F20),
    ("f21", Key::F21),
    ("f22", Key::F22),
    ("f23", Key::F23),
    ("f24", Key::F24),
    ("up", Key::UpArrow),
    ("down", Key::DownArrow),
    ("left", Key::LeftArrow),
    ("right", Key::RightArrow),
    ("space", Key::Space),
    ("return", Key::Return),
    ("tab", Key::Tab),
    ("backspace", Key::Backspace),
    ("escape", Key::Escape),
    ("caps_lock", Key::CapsLock),
    ("a", Key::KeyA),
    ("b", Key::KeyB),
    ("c", Key::KeyC),
    ("d", Key::KeyD),
    ("e", Key::KeyE),
    ("f", Key::KeyF),
    ("g", Key::KeyG),
    ("h", Key::KeyH),
    ("i", Key::KeyI),
    ("j", Key::KeyJ),
    ("k", Key::KeyK),
    ("l", Key::KeyL),
    ("m", Key::KeyM),
    ("n", Key::KeyN),
    ("o", Key::KeyO),
    ("p", Key::KeyP),
    ("q", Key::KeyQ),
    ("r", Key::KeyR),
    ("s", Key::KeyS),
    ("t", Key::KeyT),
    ("u", Key::KeyU),
    ("v", Key::KeyV),
    ("w", Key::KeyW),
    ("x", Key::KeyX),
    ("y", Key::KeyY),
    ("z", Key::KeyZ),
    ("0", Key::Num0),
    ("1", Key::Num1),
    ("2", Key::Num2),
    ("3", Key::Num3),
    ("4", Key::Num4),
    ("5", Key::Num5),
    ("6", Key::Num6),
    ("7", Key::Num7),
    ("8", Key::Num8),
    ("9", Key::Num9),
    ("backquote", Key::BackQuote),
    ("minus", Key::Minus),
    ("equal", Key::Equal),
    ("bracket_l", Key::LeftBracket),
    ("bracket_r", Key::RightBracket),
    ("semicolon", Key::SemiColon),
    ("quote", Key::Quote),
    ("backslash", Key::BackSlash),
    ("comma", Key::Comma),
    ("period", Key::Dot),
    ("slash", Key::Slash),
];

/// Why a key cannot be the chosen key. The wire names are the frontend's.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Refusal {
    TypesText,
    Combination,
    NeedsModifier,
    Reserved,
    Unsupported,
}

impl Refusal {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::TypesText => "types_text",
            Self::Combination => "combination",
            Self::NeedsModifier => "needs_modifier",
            Self::Reserved => "reserved",
            Self::Unsupported => "unsupported",
        }
    }
}

fn valid_raw_code(code: u32) -> bool {
    code <= 255 && code != GLOBE_COMPANION_CODE
}

/// The rdev key for a settings id, or `None` for anything outside the grammar.
pub(crate) fn parse_key_id(id: &str) -> Option<Key> {
    if let Some(digits) = id.strip_prefix("code_") {
        let canonical = !digits.is_empty()
            && digits.bytes().all(|b| b.is_ascii_digit())
            && (digits == "0" || !digits.starts_with('0'))
            && digits.len() <= 3;
        let code = canonical.then(|| digits.parse::<u32>().ok()).flatten()?;
        return valid_raw_code(code).then_some(Key::Unknown(code));
    }
    NAMED_KEYS
        .iter()
        .find(|(name, _)| *name == id)
        .map(|(_, key)| *key)
}

/// The named id of `key`, when it has one.
pub(crate) fn named_key_id(key: Key) -> Option<&'static str> {
    NAMED_KEYS
        .iter()
        .find(|(_, named)| *named == key)
        .map(|(name, _)| *name)
}

/// The settings id of `key`, or `None` when the grammar cannot name it.
pub(crate) fn key_id(key: Key) -> Option<String> {
    match key {
        Key::Unknown(code) if valid_raw_code(code) => Some(format!("code_{code}")),
        Key::Unknown(_) => None,
        other => named_key_id(other).map(str::to_string),
    }
}

/// A modifier as the capture and chord logic see it: the eight side-specific
/// modifiers plus Fn.
pub(crate) fn is_capture_modifier(key: Key) -> bool {
    matches!(
        key,
        Key::ShiftLeft
            | Key::ShiftRight
            | Key::Alt
            | Key::AltGr
            | Key::ControlLeft
            | Key::ControlRight
            | Key::MetaLeft
            | Key::MetaRight
            | Key::Function
    )
}

fn is_function_row(key: Key) -> bool {
    matches!(
        key,
        Key::F1
            | Key::F2
            | Key::F3
            | Key::F4
            | Key::F5
            | Key::F6
            | Key::F7
            | Key::F8
            | Key::F9
            | Key::F10
            | Key::F11
            | Key::F12
            | Key::F13
            | Key::F14
            | Key::F15
            | Key::F16
            | Key::F17
            | Key::F18
            | Key::F19
            | Key::F20
            | Key::F21
            | Key::F22
            | Key::F23
            | Key::F24
    )
}

/// Whether `key` may start dictation, and why not.
pub(crate) fn trigger_verdict(key: Key) -> Result<(), Refusal> {
    match key {
        k if is_capture_modifier(k) || is_function_row(k) => Ok(()),
        Key::UpArrow | Key::DownArrow | Key::LeftArrow | Key::RightArrow => Ok(()),
        Key::Unknown(code) if !valid_raw_code(code) => Err(Refusal::Unsupported),
        Key::Unknown(code) if TEXT_CODES.contains(&code) => Err(Refusal::TypesText),
        Key::Unknown(_) => Ok(()),
        Key::Escape | Key::CapsLock => Err(Refusal::Unsupported),
        k if named_key_id(k).is_some() => Err(Refusal::TypesText),
        _ => Err(Refusal::Unsupported),
    }
}

/// Whether `id` names a key that may start dictation.
pub(crate) fn is_trigger_key_id(id: &str) -> bool {
    parse_key_id(id).is_some_and(|key| trigger_verdict(key).is_ok())
}

/// Every named id that may start dictation (tests and catalog checks).
#[cfg(test)]
pub(crate) fn named_trigger_ids() -> impl Iterator<Item = &'static str> {
    NAMED_KEYS
        .iter()
        .filter(|(_, key)| trigger_verdict(*key).is_ok())
        .map(|(name, _)| *name)
}

/// Every named id (tests).
#[cfg(test)]
pub(crate) fn all_named_ids() -> impl Iterator<Item = (&'static str, Key)> {
    NAMED_KEYS.iter().copied()
}

/// The four modifier classes a chord names, side-agnostic.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct ModifierClasses {
    pub ctrl: bool,
    pub alt: bool,
    pub shift: bool,
    pub cmd: bool,
}

impl ModifierClasses {
    /// From `ShortcutModifierState`'s side-specific bits (Shift L/R, Option
    /// L/R, Control L/R, Command L/R in that order).
    pub(crate) fn from_side_bits(bits: u16) -> Self {
        Self {
            shift: bits & 0b0000_0011 != 0,
            alt: bits & 0b0000_1100 != 0,
            ctrl: bits & 0b0011_0000 != 0,
            cmd: bits & 0b1100_0000 != 0,
        }
    }

    fn has_chord_modifier(self) -> bool {
        self.ctrl || self.alt || self.cmd
    }

    /// The `ctrl+alt+shift+cmd+` prefix, in that order, for the held classes.
    pub(crate) fn prefix(self) -> String {
        let mut out = String::new();
        for (held, name) in [
            (self.ctrl, "ctrl"),
            (self.alt, "alt"),
            (self.shift, "shift"),
            (self.cmd, "cmd"),
        ] {
            if held {
                out.push_str(name);
                out.push('+');
            }
        }
        out
    }
}

/// A Paste Last chord: modifier classes plus one non-modifier key.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct PasteLastCombo {
    pub mods: ModifierClasses,
    pub key: Key,
}

/// Plain-Command chords macOS or Murmur's main window already own.
const RESERVED_COMMAND_KEYS: &[Key] = &[
    Key::KeyA,
    Key::KeyC,
    Key::KeyV,
    Key::KeyX,
    Key::KeyZ,
    Key::KeyQ,
    Key::KeyW,
    Key::KeyH,
    Key::KeyM,
    Key::Tab,
    Key::Space,
    Key::Comma,
    Key::KeyK,
    Key::KeyF,
    Key::KeyL,
];

/// Whether `key` may end a chord (any id-able non-modifier key except Escape
/// and Caps Lock).
fn is_chord_key(key: Key) -> bool {
    !is_capture_modifier(key)
        && !matches!(key, Key::Escape | Key::CapsLock)
        && key_id(key).is_some()
}

impl PasteLastCombo {
    /// Build a chord from held classes and a pressed key, or say why not.
    pub(crate) fn from_parts(mods: ModifierClasses, key: Key) -> Result<Self, Refusal> {
        if !is_chord_key(key) {
            return Err(Refusal::Unsupported);
        }
        if !mods.has_chord_modifier() {
            return Err(Refusal::NeedsModifier);
        }
        let combo = Self { mods, key };
        if combo.is_reserved() {
            return Err(Refusal::Reserved);
        }
        Ok(combo)
    }

    fn is_reserved(self) -> bool {
        self.mods
            == ModifierClasses {
                cmd: true,
                ..ModifierClasses::default()
            }
            && RESERVED_COMMAND_KEYS.contains(&self.key)
    }

    /// Parse a canonical id or a legacy v4 id; `Err` explains a refusal.
    pub(crate) fn parse(id: &str) -> Result<Self, Refusal> {
        let id = match id {
            "command_shift_v" => "shift+cmd+v",
            "command_option_v" => "alt+cmd+v",
            "command_control_v" => "ctrl+cmd+v",
            other => other,
        };
        let (prefix, key_part) = match id.rfind('+') {
            Some(index) => (Some(&id[..index]), &id[index + 1..]),
            None => (None, id),
        };
        let key = parse_key_id(key_part).ok_or(Refusal::Unsupported)?;
        let mut mods = ModifierClasses::default();
        let mut order = 0;
        // A `+` always follows a modifier name, so `+v` has an empty one.
        if let Some(prefix) = prefix {
            for part in prefix.split('+') {
                let rank = match part {
                    "ctrl" => 1,
                    "alt" => 2,
                    "shift" => 3,
                    "cmd" => 4,
                    _ => return Err(Refusal::Unsupported),
                };
                if rank <= order {
                    return Err(Refusal::Unsupported);
                }
                order = rank;
                match rank {
                    1 => mods.ctrl = true,
                    2 => mods.alt = true,
                    3 => mods.shift = true,
                    _ => mods.cmd = true,
                }
            }
        }
        Self::from_parts(mods, key)
    }

    /// The canonical id, e.g. `shift+cmd+v`.
    pub(crate) fn id(self) -> String {
        let key = key_id(self.key).expect("a parsed chord key always has an id");
        format!("{}{key}", self.mods.prefix())
    }

    /// Whether the held classes match this chord exactly.
    pub(crate) fn matches(self, held: ModifierClasses) -> bool {
        self.mods == held
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_named_id_round_trips() {
        let mut seen = std::collections::HashSet::new();
        for (id, key) in all_named_ids() {
            assert!(seen.insert(key), "{id} duplicates a key");
            assert_eq!(parse_key_id(id), Some(key), "{id}");
            assert_eq!(key_id(key).as_deref(), Some(id), "{id}");
        }
        // 9 modifiers, F1–F24, 4 arrows, 6 editing keys, 26 letters,
        // 10 digits, 11 punctuation keys.
        assert_eq!(seen.len(), 90);
    }

    #[test]
    fn raw_codes_have_one_canonical_spelling() {
        assert_eq!(parse_key_id("code_0"), Some(Key::Unknown(0)));
        assert_eq!(parse_key_id("code_115"), Some(Key::Unknown(115)));
        assert_eq!(parse_key_id("code_255"), Some(Key::Unknown(255)));
        for bad in [
            "code_256",
            "code_179",
            "code_00",
            "code_010",
            "code_",
            "code_-1",
            "code_+5",
            "code_1a",
            "code_1000",
            "code_0115",
            "Code_1",
            "code 1",
        ] {
            assert_eq!(parse_key_id(bad), None, "{bad}");
        }
        assert_eq!(key_id(Key::Unknown(115)).as_deref(), Some("code_115"));
        assert_eq!(key_id(Key::Unknown(179)), None);
        assert_eq!(key_id(Key::Unknown(256)), None);
        assert_eq!(key_id(Key::Home), None);
        assert_eq!(key_id(Key::KpReturn), None);
        assert_eq!(parse_key_id(""), None);
        assert_eq!(parse_key_id("unknown"), None);
        assert_eq!(parse_key_id("F1"), None);
    }

    #[test]
    fn trigger_rule_allows_modifiers_function_row_arrows_and_non_text_codes() {
        let allowed: Vec<_> = named_trigger_ids().collect();
        assert_eq!(
            allowed,
            [
                "shift_l", "shift_r", "alt_l", "alt_r", "ctrl_l", "ctrl_r", "cmd_l", "cmd_r", "fn",
                "f1", "f2", "f3", "f4", "f5", "f6", "f7", "f8", "f9", "f10", "f11", "f12", "f13",
                "f14", "f15", "f16", "f17", "f18", "f19", "f20", "f21", "f22", "f23", "f24", "up",
                "down", "left", "right",
            ]
        );
        for code in [
            0u32, 1, 71, 102, 104, 114, 115, 116, 117, 119, 121, 176, 255,
        ] {
            assert!(is_trigger_key_id(&format!("code_{code}")), "{code}");
        }
        for code in TEXT_CODES {
            assert_eq!(
                trigger_verdict(Key::Unknown(*code)),
                Err(Refusal::TypesText),
                "{code}"
            );
            assert!(!is_trigger_key_id(&format!("code_{code}")));
        }
        for id in [
            "a",
            "z",
            "0",
            "9",
            "space",
            "return",
            "tab",
            "backspace",
            "comma",
            "period",
        ] {
            assert_eq!(
                trigger_verdict(parse_key_id(id).unwrap()),
                Err(Refusal::TypesText),
                "{id}"
            );
        }
        for key in [
            Key::Escape,
            Key::CapsLock,
            Key::Unknown(179),
            Key::Home,
            Key::KpReturn,
        ] {
            assert_eq!(trigger_verdict(key), Err(Refusal::Unsupported), "{key:?}");
        }
        assert!(!is_trigger_key_id("escape"));
        assert!(!is_trigger_key_id("caps_lock"));
        assert!(!is_trigger_key_id("mouse_4"));
    }

    #[test]
    fn combos_parse_format_and_normalize_legacy_ids() {
        for (input, canonical) in [
            ("shift+cmd+v", "shift+cmd+v"),
            ("ctrl+alt+f5", "ctrl+alt+f5"),
            ("cmd+code_115", "cmd+code_115"),
            ("ctrl+alt+shift+cmd+space", "ctrl+alt+shift+cmd+space"),
            ("alt+up", "alt+up"),
            ("command_shift_v", "shift+cmd+v"),
            ("command_option_v", "alt+cmd+v"),
            ("command_control_v", "ctrl+cmd+v"),
        ] {
            assert_eq!(
                PasteLastCombo::parse(input)
                    .map(PasteLastCombo::id)
                    .as_deref(),
                Ok(canonical),
                "{input}"
            );
        }
        for bad in [
            "",
            "v",
            "cmd+",
            "+v",
            "cmd+shift+v",
            "shift+shift+cmd+v",
            "cmd+cmd+v",
            "super+v",
            "cmd+shift_l",
            "cmd+fn",
            "cmd+escape",
            "cmd+caps_lock",
            "cmd+code_179",
            "cmd+code_256",
            "Cmd+V",
            "command_shift_p",
        ] {
            assert!(PasteLastCombo::parse(bad).is_err(), "{bad}");
        }
        assert_eq!(
            PasteLastCombo::parse("shift+v"),
            Err(Refusal::NeedsModifier)
        );
        assert_eq!(PasteLastCombo::parse("f5"), Err(Refusal::NeedsModifier));
    }

    #[test]
    fn plain_command_system_and_murmur_chords_are_reserved() {
        for key in [
            "a", "c", "v", "x", "z", "q", "w", "h", "m", "tab", "space", "comma", "k", "f", "l",
        ] {
            assert_eq!(
                PasteLastCombo::parse(&format!("cmd+{key}")),
                Err(Refusal::Reserved),
                "{key}"
            );
            // Only the plain-Command chord is reserved.
            assert!(
                PasteLastCombo::parse(&format!("shift+cmd+{key}")).is_ok(),
                "{key}"
            );
            assert!(
                PasteLastCombo::parse(&format!("ctrl+{key}")).is_ok(),
                "{key}"
            );
        }
        assert!(PasteLastCombo::parse("cmd+b").is_ok());
    }

    #[test]
    fn chord_matching_is_exact_and_side_agnostic() {
        let combo = PasteLastCombo::parse("shift+cmd+v").unwrap();
        let shift_l = 1 << 0;
        let shift_r = 1 << 1;
        let alt_l = 1 << 2;
        let cmd_l = 1 << 6;
        let cmd_r = 1 << 7;
        assert!(combo.matches(ModifierClasses::from_side_bits(shift_l | cmd_l)));
        assert!(combo.matches(ModifierClasses::from_side_bits(shift_r | cmd_r)));
        assert!(combo.matches(ModifierClasses::from_side_bits(shift_l | shift_r | cmd_r)));
        assert!(!combo.matches(ModifierClasses::from_side_bits(alt_l | shift_l | cmd_l)));
        assert!(!combo.matches(ModifierClasses::from_side_bits(cmd_l)));
        assert_eq!(
            ModifierClasses::from_side_bits(alt_l | shift_r | cmd_r).prefix(),
            "alt+shift+cmd+"
        );
        assert_eq!(ModifierClasses::default().prefix(), "");
    }

    /// The frontend's `keys.test.ts` reads the same file.
    #[test]
    fn classification_matches_the_shared_frontend_contract() {
        let contract: serde_json::Value =
            serde_json::from_str(include_str!("../../../src/lib/keyIdContract.json")).unwrap();
        let ids = |path: &str| -> Vec<String> {
            contract
                .pointer(path)
                .and_then(serde_json::Value::as_array)
                .unwrap_or_else(|| panic!("{path} is missing"))
                .iter()
                .map(|id| id.as_str().unwrap().to_owned())
                .collect()
        };
        let trigger = |id: &str| match parse_key_id(id) {
            None => "unsupported",
            Some(key) => trigger_verdict(key).map_or_else(Refusal::as_str, |()| "allowed"),
        };
        for verdict in ["allowed", "types_text", "unsupported"] {
            for id in ids(&format!("/triggers/{verdict}")) {
                assert_eq!(trigger(&id), verdict, "trigger {id:?}");
                assert_eq!(
                    is_trigger_key_id(&id),
                    verdict == "allowed",
                    "trigger {id:?}"
                );
            }
        }
        let canonical = contract
            .pointer("/combos/canonical")
            .and_then(serde_json::Value::as_object)
            .unwrap();
        for (id, expected) in canonical {
            let combo = PasteLastCombo::parse(id)
                .unwrap_or_else(|refusal| panic!("combo {id:?} refused: {}", refusal.as_str()));
            assert_eq!(combo.id(), expected.as_str().unwrap(), "combo {id:?}");
        }
        for verdict in ["needs_modifier", "reserved", "unsupported"] {
            for id in ids(&format!("/combos/{verdict}")) {
                assert_eq!(
                    PasteLastCombo::parse(&id).err().map(Refusal::as_str),
                    Some(verdict),
                    "combo {id:?}"
                );
            }
        }
    }
}
