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

/// Words from the user's vocabulary (and code vocabulary) for this recording,
/// lowercased. A transcript whose first word is one of them keeps its case.
/// No `Debug`: it holds user vocabulary and must stay out of logs.
#[derive(Clone, Default)]
pub(crate) struct ProtectedWords(std::sync::Arc<std::collections::HashSet<String>>);

impl ProtectedWords {
    /// Tokenize the frozen vocabulary prompt (comma-joined written forms).
    /// Any extra prose in the prompt only widens protection.
    pub(crate) fn from_vocabulary(prompt: Option<&str>) -> Self {
        let words = prompt
            .unwrap_or_default()
            .split(|c: char| !c.is_alphanumeric())
            .filter(|word| !word.is_empty())
            .map(str::to_lowercase)
            .collect();
        Self(std::sync::Arc::new(words))
    }

    fn contains(&self, lowercase_word: &str) -> bool {
        self.0.contains(lowercase_word)
    }
}

/// The joining decision for one recording: whether to join at all, plus the
/// vocabulary that must keep its capital. Paste Last retains this, never text.
#[derive(Clone)]
pub(crate) struct InsertionPolicy {
    pub(crate) spacing: SpacingPolicy,
    pub(crate) protected: ProtectedWords,
}

impl InsertionPolicy {
    pub(crate) fn new(spacing: SpacingPolicy, vocabulary_prompt: Option<&str>) -> Self {
        Self {
            spacing,
            protected: ProtectedWords::from_vocabulary(vocabulary_prompt),
        }
    }

    #[cfg(test)]
    pub(crate) fn off() -> Self {
        Self::new(SpacingPolicy::Off, None)
    }
}

/// The character before the caret shows the insertion continues a sentence:
/// a word, a comma, or a semicolon. Sentence ends, closing brackets and quotes,
/// and `:` (whose following capital is often deliberate) keep the capital.
fn continues_sentence(before: char) -> bool {
    is_word_char(before) || matches!(before, ',' | ';')
}

/// Common English words that start a dictated clause and are rarely names or
/// acronyms. Words that double as common names, months, places, or languages
/// (will, may, mark, bill, rose, june, august, nice, china, turkey, go, …) are
/// deliberately absent, as is the pronoun "I" in every form.
const CONTINUATION_WORDS: &[&str] = &[
    "a",
    "about",
    "above",
    "actually",
    "after",
    "afterwards",
    "again",
    "against",
    "all",
    "almost",
    "along",
    "already",
    "also",
    "although",
    "always",
    "am",
    "among",
    "an",
    "and",
    "another",
    "any",
    "anyone",
    "anything",
    "anyway",
    "anywhere",
    "are",
    "around",
    "as",
    "ask",
    "at",
    "away",
    "back",
    "basically",
    "be",
    "because",
    "been",
    "before",
    "being",
    "below",
    "best",
    "better",
    "between",
    "both",
    "bring",
    "but",
    "buy",
    "by",
    "call",
    "came",
    "can",
    "cannot",
    "check",
    "come",
    "could",
    "definitely",
    "did",
    "do",
    "does",
    "doing",
    "done",
    "down",
    "during",
    "each",
    "either",
    "else",
    "especially",
    "even",
    "eventually",
    "ever",
    "every",
    "everyone",
    "everything",
    "everywhere",
    "except",
    "few",
    "finally",
    "find",
    "first",
    "for",
    "from",
    "get",
    "gets",
    "getting",
    "give",
    "going",
    "gone",
    "got",
    "had",
    "has",
    "have",
    "having",
    "he",
    "her",
    "here",
    "hers",
    "herself",
    "him",
    "himself",
    "his",
    "how",
    "however",
    "if",
    "in",
    "including",
    "instead",
    "into",
    "is",
    "it",
    "its",
    "itself",
    "just",
    "keep",
    "kind",
    "know",
    "last",
    "later",
    "least",
    "less",
    "let",
    "like",
    "likely",
    "look",
    "lot",
    "lots",
    "made",
    "make",
    "many",
    "maybe",
    "me",
    "meanwhile",
    "might",
    "mine",
    "more",
    "most",
    "much",
    "must",
    "my",
    "myself",
    "need",
    "needs",
    "neither",
    "never",
    "next",
    "no",
    "nobody",
    "none",
    "nor",
    "not",
    "nothing",
    "now",
    "of",
    "off",
    "often",
    "on",
    "once",
    "one",
    "only",
    "onto",
    "or",
    "other",
    "others",
    "otherwise",
    "our",
    "ours",
    "ourselves",
    "out",
    "over",
    "perhaps",
    "please",
    "probably",
    "put",
    "quite",
    "rather",
    "really",
    "remember",
    "right",
    "said",
    "same",
    "say",
    "see",
    "send",
    "she",
    "should",
    "since",
    "so",
    "some",
    "somebody",
    "someone",
    "something",
    "sometimes",
    "somewhere",
    "soon",
    "still",
    "such",
    "sure",
    "take",
    "tell",
    "than",
    "that",
    "the",
    "their",
    "theirs",
    "them",
    "themselves",
    "then",
    "there",
    "therefore",
    "these",
    "they",
    "thing",
    "things",
    "think",
    "this",
    "those",
    "though",
    "through",
    "thus",
    "to",
    "today",
    "together",
    "tomorrow",
    "tonight",
    "too",
    "toward",
    "towards",
    "try",
    "two",
    "under",
    "unless",
    "until",
    "up",
    "upon",
    "us",
    "use",
    "usually",
    "very",
    "via",
    "want",
    "was",
    "way",
    "we",
    "well",
    "went",
    "were",
    "what",
    "whatever",
    "when",
    "whenever",
    "where",
    "whereas",
    "wherever",
    "whether",
    "which",
    "while",
    "who",
    "whoever",
    "whole",
    "whom",
    "whose",
    "why",
    "with",
    "within",
    "without",
    "would",
    "yes",
    "yesterday",
    "yet",
    "you",
    "your",
    "yours",
    "yourself",
];

/// The transcript with its first letter lowercased, when that is safe for a
/// continuation. Returns `None` to keep the transcript as delivered.
///
/// Conservative by construction: the first word must be title case (an
/// uppercase letter followed only by lowercase letters, at least two letters,
/// so "I", "A", acronyms, and camel-case brands are excluded), must be a
/// common clause-starting word from [`CONTINUATION_WORDS`], and must not be in
/// the user's vocabulary. A common noun such as "Bananas" therefore keeps its
/// capital: missing a lowercase is today's behaviour, while lowercasing a name
/// would be a new error.
fn is_continuation_word(word: &str) -> bool {
    static SET: std::sync::OnceLock<std::collections::HashSet<&'static str>> =
        std::sync::OnceLock::new();
    SET.get_or_init(|| CONTINUATION_WORDS.iter().copied().collect())
        .contains(word)
}

fn lowercased_continuation_first_char(
    transcript: &str,
    protected: &ProtectedWords,
) -> Option<(char, usize)> {
    let word_len = transcript
        .char_indices()
        .find(|(_, c)| !c.is_alphabetic())
        .map_or(transcript.len(), |(index, _)| index);
    let word = &transcript[..word_len];
    let mut letters = word.chars();
    let first = letters.next()?;
    let rest = letters.as_str();
    if !first.is_uppercase() || rest.is_empty() || !rest.chars().all(char::is_lowercase) {
        return None;
    }
    let mut lower_first = first.to_lowercase();
    let lower = lower_first.next()?;
    if lower_first.next().is_some() {
        return None;
    }
    if word.is_ascii() && word.len() <= 32 {
        let mut buf = [0_u8; 32];
        buf[0] = lower as u8;
        buf[1..word.len()].copy_from_slice(rest.as_bytes());
        let lowercase_word = std::str::from_utf8(&buf[..word.len()]).ok()?;
        if !is_continuation_word(lowercase_word) || protected.contains(lowercase_word) {
            return None;
        }
    } else {
        let lowercase_word = format!("{lower}{rest}");
        if !is_continuation_word(&lowercase_word) || protected.contains(&lowercase_word) {
            return None;
        }
    }
    Some((lower, first.len_utf8()))
}

/// The text to place on the clipboard for a paste at `before`: one leading
/// space when the insertion joins existing text, and a lowercased first word
/// when it also continues a sentence.
pub(crate) fn joined<'a>(
    spacing: SpacingPolicy,
    protected: &ProtectedWords,
    before: CaretContext,
    transcript: &'a str,
) -> std::borrow::Cow<'a, str> {
    if !leading_separator(spacing, before, transcript) {
        return std::borrow::Cow::Borrowed(transcript);
    }
    let continued = match before {
        CaretContext::After(before) if continues_sentence(before) => {
            lowercased_continuation_first_char(transcript, protected)
        }
        _ => None,
    };
    let mut out = String::with_capacity(transcript.len() + 1);
    out.push(' ');
    match continued {
        Some((lower, first_len)) => {
            out.push(lower);
            out.push_str(&transcript[first_len..]);
        }
        None => out.push_str(transcript),
    }
    std::borrow::Cow::Owned(out)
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
        let none = ProtectedWords::default();
        assert_eq!(
            joined(SpacingPolicy::Prose, &none, After('.'), "Next."),
            " Next."
        );
        assert!(matches!(
            joined(SpacingPolicy::Prose, &none, After(' '), "Next."),
            std::borrow::Cow::Borrowed("Next.")
        ));
        assert!(matches!(
            joined(SpacingPolicy::Off, &none, After(','), "The"),
            std::borrow::Cow::Borrowed("The")
        ));
    }

    fn continue_at(before: CaretContext, transcript: &str) -> String {
        joined(
            SpacingPolicy::Prose,
            &ProtectedWords::default(),
            before,
            transcript,
        )
        .into_owned()
    }

    #[test]
    fn round_three_repros_lowercase_common_continuations() {
        assert_eq!(
            continue_at(After('r'), "The dentist appointment next week."),
            " the dentist appointment next week."
        );
        assert_eq!(
            continue_at(After(','), "We will move the picnic indoors."),
            " we will move the picnic indoors."
        );
        assert_eq!(continue_at(After(';'), "Then we left."), " then we left.");
        assert_eq!(continue_at(After('3'), "Of them"), " of them");
        assert_eq!(continue_at(After('d'), "It's fine."), " it's fine.");
        assert_eq!(continue_at(After('d'), "Also—maybe"), " also—maybe");
        // A common noun is not on the allowlist: the capital stays (today's
        // behaviour) rather than risking a lowercased name.
        assert_eq!(
            continue_at(After('d'), "Bananas at the market."),
            " Bananas at the market."
        );
    }

    #[test]
    fn sentence_boundaries_keep_the_capital() {
        for before in ['.', '!', '?', ':', ')', '\u{201D}', '\u{2026}'] {
            assert_eq!(
                continue_at(After(before), "The end"),
                " The end",
                "{before:?}"
            );
        }
        // No separator: the transcript is untouched, capital included.
        for before in [After(' '), After('\n'), StartOfField, Unavailable] {
            assert_eq!(continue_at(before, "The end"), "The end", "{before:?}");
        }
    }

    #[test]
    fn names_acronyms_and_the_pronoun_i_keep_their_case() {
        for transcript in [
            "John called.",
            "Paris in spring.",
            "Monday works.",
            "Will you come?",
            "May I?",
            "Mark it done.",
            "Nice is lovely.",
            "Go is fast.",
            "NASA launched.",
            "USA today",
            "IT fixed it.",
            "OK then",
            "THE END",
            "TheBrand rocks",
            "McDonald's",
            "I think so.",
            "I'm late.",
            "I'll go.",
            "I've seen it.",
            "I'd say no.",
            "A dozen eggs",
            "\u{00C9}cole",
            "12 apples",
            "\"Quoted\"",
        ] {
            assert_eq!(
                continue_at(After('d'), transcript),
                format!(" {transcript}"),
                "{transcript}"
            );
        }
    }

    #[test]
    fn user_vocabulary_keeps_its_capital() {
        let protected = ProtectedWords::from_vocabulary(Some("Murmur, The Verge, Tauri"));
        assert_eq!(
            joined(
                SpacingPolicy::Prose,
                &protected,
                After('d'),
                "The Verge said"
            )
            .into_owned(),
            " The Verge said"
        );
        assert_eq!(
            joined(SpacingPolicy::Prose, &protected, After('d'), "We use Tauri").into_owned(),
            " we use Tauri"
        );
        assert_eq!(
            joined(
                SpacingPolicy::Prose,
                &ProtectedWords::from_vocabulary(None),
                After('d'),
                "The end"
            )
            .into_owned(),
            " the end"
        );
    }

    #[test]
    fn insertion_policy_carries_spacing_and_vocabulary() {
        let policy = InsertionPolicy::new(SpacingPolicy::Prose, Some("These"));
        assert_eq!(policy.spacing, SpacingPolicy::Prose);
        assert!(policy.protected.contains("these"));
        assert_eq!(InsertionPolicy::off().spacing, SpacingPolicy::Off);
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
