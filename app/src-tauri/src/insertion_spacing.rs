//! Separator decision for text inserted next to existing field text.
//!
//! Back-to-back dictations into one field used to run together
//! (`…afternoon.Second…`). The paste path reads only the single character
//! before the insertion point and asks [`leading_separator`] whether a typist
//! would put a space there. Every uncertain input answers "no", which is the
//! behaviour before this module existed.

/// What the focused field reported immediately before the insertion point.
/// Carries at most one character and is never logged.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum CaretContext {
    /// The field could not be read reliably (no AX value, secure or
    /// unsupported field, failed or timed-out query, fallback transport).
    Unavailable,
    /// The insertion point is at the start of the field.
    StartOfField,
    /// The character immediately before the insertion point (or before the
    /// selection the paste replaces).
    After(char),
}

/// Whether the delivery context allows prose joining at all.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum SpacingPolicy {
    /// Terminal, command, and code contexts: insert the transcript unchanged.
    Off,
    /// Ordinary text fields: add a space where a typist would.
    Prose,
}

impl SpacingPolicy {
    /// Policy frozen from the recording's resolved context. Command and code
    /// registers keep exact insertion because a joining space can change what a
    /// shell or compiler sees.
    pub(crate) fn for_context(
        register: crate::state::TextRegister,
        ide_context_enabled: bool,
        cli_formatting_mode: crate::cli_command::CliFormattingMode,
    ) -> Self {
        use crate::state::TextRegister;
        if ide_context_enabled
            || cli_formatting_mode == crate::cli_command::CliFormattingMode::Enabled
            || matches!(register, TextRegister::Technical | TextRegister::Terminal)
        {
            Self::Off
        } else {
            Self::Prose
        }
    }

    /// Terminals and code editors are excluded by bundle id even when no
    /// profile marks them: a terminal's accessibility caret need not match the
    /// shell cursor, and `.` before a member name is not a sentence end.
    pub(crate) fn for_bundle(self, bundle_id: Option<&str>) -> Self {
        match bundle_id {
            Some(id) if is_terminal_or_code_editor(id) => Self::Off,
            _ => self,
        }
    }
}

const EXCLUDED_BUNDLE_IDS: &[&str] = &[
    // Terminals.
    "com.apple.Terminal",
    "com.googlecode.iterm2",
    "com.mitchellh.ghostty",
    "dev.warp.Warp-Stable",
    "dev.warp.Warp",
    "net.kovidgoyal.kitty",
    "org.alacritty",
    "io.alacritty",
    "com.github.wez.wezterm",
    "co.zeit.hyper",
    "com.raphaelamorim.rio",
    // Code editors and IDEs (their integrated terminals included).
    "com.microsoft.VSCode",
    "com.microsoft.VSCodeInsiders",
    "com.vscodium",
    "com.todesktop.230313mzl4w4u92",
    "com.exafunction.windsurf",
    "com.apple.dt.Xcode",
    "dev.zed.Zed",
    "dev.zed.Zed-Preview",
    "com.sublimetext.4",
    "com.sublimetext.3",
    "com.panic.Nova",
    "com.google.android.studio",
];

fn is_terminal_or_code_editor(bundle_id: &str) -> bool {
    EXCLUDED_BUNDLE_IDS.contains(&bundle_id) || bundle_id.starts_with("com.jetbrains.")
}

/// Scripts written without spaces between words. A space next to them is
/// wrong, so they never join.
fn is_unspaced_script(c: char) -> bool {
    matches!(c as u32,
        0x0E00..=0x0EFF      // Thai, Lao
        | 0x1000..=0x109F    // Myanmar
        | 0x1780..=0x17FF    // Khmer
        | 0x2E80..=0x2FDF    // CJK radicals
        | 0x3000..=0x30FF    // CJK punctuation, Hiragana, Katakana
        | 0x3100..=0x31FF    // Bopomofo, Katakana extensions
        | 0x3400..=0x4DBF    // CJK extension A
        | 0x4E00..=0x9FFF    // CJK unified ideographs
        | 0xF900..=0xFAFF    // CJK compatibility ideographs
        | 0xFF00..=0xFFEF    // Halfwidth and fullwidth forms
        | 0x20000..=0x3FFFF  // CJK extensions B onward
    )
}

fn is_word_char(c: char) -> bool {
    c.is_alphanumeric() && !is_unspaced_script(c)
}

/// Characters after which a typist puts a space before the next word: the end
/// of a word, or closing / clause punctuation. Anything else (whitespace,
/// opening brackets and quotes, straight quotes whose direction is unknown,
/// `-`, `/`, `@`, `#`, `_`, unspaced scripts, emoji) does not join.
fn ends_a_word(c: char) -> bool {
    is_word_char(c)
        || matches!(
            c,
            '.' | ',' | ';' | ':' | '!' | '?' | ')' | ']' | '}' | '\u{201D}' // ”
                | '\u{2019}' // ’
                | '\u{00BB}' // »
                | '\u{203A}' // ›
                | '\u{2026}' // …
                | '%'
        )
}

/// Characters a new word or phrase can start with that want a space before
/// them. Punctuation that attaches to the previous word (`.`, `,`, `'s`, `)`,
/// `…`) is excluded by omission.
fn starts_a_word(c: char) -> bool {
    is_word_char(c)
        || matches!(
            c,
            '(' | '[' | '{' | '\u{201C}' // “
                | '\u{2018}' // ‘
                | '\u{00AB}' // «
                | '"'
                | '$'
                | '#'
                | '@'
                | '\u{00BF}' // ¿
                | '\u{00A1}' // ¡
        )
}

/// Whether `transcript` should be preceded by one ASCII space when inserted at
/// a caret described by `before`.
pub(crate) fn leading_separator(
    policy: SpacingPolicy,
    before: CaretContext,
    transcript: &str,
) -> bool {
    if policy == SpacingPolicy::Off {
        return false;
    }
    let CaretContext::After(before) = before else {
        return false;
    };
    let Some(first) = transcript.chars().next() else {
        return false;
    };
    ends_a_word(before) && starts_a_word(first)
}

/// The text to place on the clipboard for a paste at `before`.
pub(crate) fn joined<'a>(
    policy: SpacingPolicy,
    before: CaretContext,
    transcript: &'a str,
) -> std::borrow::Cow<'a, str> {
    if leading_separator(policy, before, transcript) {
        std::borrow::Cow::Owned(format!(" {transcript}"))
    } else {
        std::borrow::Cow::Borrowed(transcript)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cli_command::CliFormattingMode;
    use crate::state::TextRegister;
    use CaretContext::{After, StartOfField, Unavailable};

    fn prose(before: CaretContext, transcript: &str) -> bool {
        leading_separator(SpacingPolicy::Prose, before, transcript)
    }

    #[test]
    fn joins_after_sentence_end_and_word() {
        assert!(prose(After('.'), "Second dictation started right away."));
        assert!(prose(After('d'), "and then"));
        assert!(prose(After('7'), "apples"));
        assert!(prose(After('!'), "Next"));
        assert!(prose(After('?'), "Yes"));
        assert!(prose(After(','), "then"));
        assert!(prose(After(':'), "first"));
        assert!(prose(After(')'), "and"));
        assert!(prose(After('\u{201D}'), "she said"));
        assert!(prose(After('\u{2026}'), "anyway"));
        assert!(prose(After('é'), "ok"));
        assert!(prose(After('한'), "다음"));
    }

    #[test]
    fn joins_before_opening_punctuation_and_symbols() {
        for transcript in [
            "(see above)",
            "\"quoted\"",
            "\u{201C}quoted\u{201D}",
            "$5",
            "#tag",
            "@name",
            "\u{00BF}Qué?",
        ] {
            assert!(prose(After('.'), transcript), "{transcript}");
        }
    }

    #[test]
    fn unreadable_or_start_of_field_is_unchanged() {
        assert!(!prose(Unavailable, "Hello"));
        assert!(!prose(StartOfField, "Hello"));
        assert!(!prose(After('.'), ""));
    }

    #[test]
    fn no_space_after_whitespace_or_newline() {
        for before in [' ', '\t', '\n', '\r', '\u{00A0}', '\u{2028}', '\u{3000}'] {
            assert!(!prose(After(before), "Hello"), "{before:?}");
        }
    }

    #[test]
    fn no_space_after_opening_bracket_or_quote() {
        for before in [
            '(', '[', '{', '<', '"', '\'', '`', '\u{201C}', '\u{2018}', '\u{00AB}', '\u{00BF}',
        ] {
            assert!(!prose(After(before), "Hello"), "{before:?}");
        }
    }

    #[test]
    fn no_space_after_joining_symbols() {
        for before in [
            '-', '/', '\\', '@', '#', '_', '=', '+', '*', '&', '$', '~', '|', '\u{2014}',
        ] {
            assert!(!prose(After(before), "word"), "{before:?}");
        }
    }

    #[test]
    fn no_space_before_attaching_punctuation() {
        for transcript in [
            ".",
            ", and",
            "; then",
            ": list",
            "! wow",
            "? really",
            ") done",
            "] x",
            "'s fine",
            "\u{2019}s",
            "\u{2026}",
            "%",
            "-based",
            "\u{201D}",
        ] {
            assert!(!prose(After('d'), transcript), "{transcript}");
        }
    }

    #[test]
    fn no_space_when_transcript_starts_with_whitespace() {
        assert!(!prose(After('.'), " Hello"));
        assert!(!prose(After('.'), "\n\nNew paragraph"));
        assert!(!prose(After('.'), "\tindent"));
    }

    #[test]
    fn unspaced_scripts_never_join() {
        assert!(!prose(After('。'), "次"));
        assert!(!prose(After('字'), "次"));
        assert!(!prose(After('.'), "次の文"));
        assert!(!prose(After('a'), "カタカナ"));
        assert!(!prose(After('ก'), "next"));
        assert!(!prose(After('！'), "Next"));
    }

    #[test]
    fn emoji_and_other_symbols_do_not_join() {
        assert!(!prose(After('\u{1F44D}'), "Next"));
        assert!(!prose(After('.'), "\u{1F44D} nice"));
    }

    #[test]
    fn off_policy_never_joins() {
        assert!(!leading_separator(SpacingPolicy::Off, After('.'), "Hello"));
        assert!(!leading_separator(SpacingPolicy::Off, After('d'), "ls"));
    }

    #[test]
    fn joined_prefixes_exactly_one_space_or_borrows() {
        assert_eq!(joined(SpacingPolicy::Prose, After('.'), "Next."), " Next.");
        assert!(matches!(
            joined(SpacingPolicy::Prose, After(' '), "Next."),
            std::borrow::Cow::Borrowed("Next.")
        ));
        assert!(matches!(
            joined(SpacingPolicy::Off, After('.'), "Next."),
            std::borrow::Cow::Borrowed("Next.")
        ));
    }

    #[test]
    fn command_and_code_contexts_are_off() {
        let auto = CliFormattingMode::Auto;
        assert_eq!(
            SpacingPolicy::for_context(TextRegister::Everyday, false, auto),
            SpacingPolicy::Prose
        );
        assert_eq!(
            SpacingPolicy::for_context(TextRegister::Notes, false, CliFormattingMode::Disabled),
            SpacingPolicy::Prose
        );
        assert_eq!(
            SpacingPolicy::for_context(TextRegister::Verbatim, false, CliFormattingMode::Disabled),
            SpacingPolicy::Prose
        );
        assert_eq!(
            SpacingPolicy::for_context(TextRegister::Terminal, false, auto),
            SpacingPolicy::Off
        );
        assert_eq!(
            SpacingPolicy::for_context(TextRegister::Technical, false, auto),
            SpacingPolicy::Off
        );
        assert_eq!(
            SpacingPolicy::for_context(TextRegister::Everyday, true, auto),
            SpacingPolicy::Off
        );
        assert_eq!(
            SpacingPolicy::for_context(TextRegister::Everyday, false, CliFormattingMode::Enabled),
            SpacingPolicy::Off
        );
    }

    #[test]
    fn terminals_and_code_editors_are_off_by_bundle() {
        for id in [
            "com.apple.Terminal",
            "com.googlecode.iterm2",
            "com.mitchellh.ghostty",
            "com.microsoft.VSCode",
            "com.apple.dt.Xcode",
            "com.jetbrains.intellij",
            "dev.zed.Zed",
        ] {
            assert_eq!(
                SpacingPolicy::Prose.for_bundle(Some(id)),
                SpacingPolicy::Off,
                "{id}"
            );
        }
        for id in [
            Some("com.apple.TextEdit"),
            Some("com.apple.Safari"),
            Some("com.apple.Notes"),
            None,
        ] {
            assert_eq!(
                SpacingPolicy::Prose.for_bundle(id),
                SpacingPolicy::Prose,
                "{id:?}"
            );
        }
        assert_eq!(
            SpacingPolicy::Off.for_bundle(Some("com.apple.TextEdit")),
            SpacingPolicy::Off
        );
    }
}
