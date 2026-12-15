//! Deterministic rendering for explicitly spoken punctuation and structure.
//!
//! This module is the single implementation of token matching, whitespace
//! attachment, ASR-punctuation arbitration, paired delimiters, and the
//! sentence-boundary-aware `scratch that` action. Higher-level prose grammars
//! (email, URL, enumeration, and backtracking) remain in `smart_formatting`.

use aho_corasick::{AhoCorasick, MatchKind};
use std::sync::OnceLock;

const MAX_INPUT_BYTES: usize = 16 * 1024;
const MAX_PAIRED_CONTENT_CHARS: usize = 240;

pub(crate) const BASIC_COMMAND_PHRASES: &[&str] = &[
    "new paragraph",
    "new line",
    "scratch that",
    "open paren",
    "close paren",
    "question mark",
    "period",
    "comma",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum SpokenStructurePolicy {
    Off,
    Basic,
    Extended,
    Union,
}

impl SpokenStructurePolicy {
    pub(crate) fn resolve(voice_commands_enabled: bool, smart_formatting_enabled: bool) -> Self {
        match (voice_commands_enabled, smart_formatting_enabled) {
            (false, false) => Self::Off,
            (true, false) => Self::Basic,
            (false, true) => Self::Extended,
            (true, true) => Self::Union,
        }
    }

    pub(crate) fn is_enabled(self) -> bool {
        self != Self::Off
    }

    fn includes_extended(self) -> bool {
        matches!(self, Self::Extended | Self::Union)
    }
}

#[derive(Clone, Copy)]
enum Marker {
    Break(&'static str),
    Punctuation(&'static str),
    Infix(&'static str),
    Tight(&'static str),
    OpenBracket(&'static str),
    CloseBracket(&'static str),
    ScratchThat,
}

const BASIC_MARKERS: &[(&str, Marker)] = &[
    ("new paragraph", Marker::Break("\n\n")),
    ("new line", Marker::Break("\n")),
    ("scratch that", Marker::ScratchThat),
    ("open paren", Marker::OpenBracket("(")),
    ("close paren", Marker::CloseBracket(")")),
    ("question mark", Marker::Punctuation("?")),
    ("period", Marker::Punctuation(".")),
    ("comma", Marker::Punctuation(",")),
];

const EXTENDED_MARKERS: &[(&str, Marker)] = &[
    ("new paragraph", Marker::Break("\n\n")),
    ("new line", Marker::Break("\n")),
    ("exclamation mark", Marker::Punctuation("!")),
    ("question mark", Marker::Punctuation("?")),
    ("semicolon", Marker::Punctuation(";")),
    ("colon", Marker::Punctuation(":")),
    ("period", Marker::Punctuation(".")),
    ("comma", Marker::Punctuation(",")),
    ("em dash", Marker::Infix("—")),
    ("en dash", Marker::Infix("–")),
    ("at sign", Marker::Infix("@")),
    ("hash sign", Marker::Infix("#")),
    ("number sign", Marker::Infix("#")),
    ("percent sign", Marker::Infix("%")),
    ("plus sign", Marker::Infix("+")),
    ("equals sign", Marker::Infix("=")),
    ("ampersand", Marker::Infix("&")),
    ("forward slash", Marker::Tight("/")),
    ("back slash", Marker::Tight("\\")),
    ("backslash", Marker::Tight("\\")),
    ("slash", Marker::Tight("/")),
    ("hyphen", Marker::Tight("-")),
];

const UNION_ONLY_MARKERS: &[(&str, Marker)] = &[
    ("scratch that", Marker::ScratchThat),
    ("open paren", Marker::OpenBracket("(")),
    ("close paren", Marker::CloseBracket(")")),
];

pub(crate) fn apply_spoken_structure(input: &str, policy: SpokenStructurePolicy) -> String {
    if !policy.is_enabled() || input.trim().is_empty() || input.len() > MAX_INPUT_BYTES {
        return input.to_string();
    }

    let paired = if policy.includes_extended() {
        replace_paired_markers(input, policy)
    } else {
        input.to_string()
    };
    replace_markers(&paired, policy)
}

fn contains_open_prefix_ascii(input: &str) -> bool {
    static OPEN_AC: OnceLock<AhoCorasick> = OnceLock::new();
    let ac = OPEN_AC.get_or_init(|| {
        AhoCorasick::builder()
            .ascii_case_insensitive(true)
            .build(["open "])
            .expect("open prefix automaton builds")
    });
    ac.find(input).is_some()
}

fn marker_automaton(policy: SpokenStructurePolicy) -> Option<&'static AhoCorasick> {
    static BASIC_AC: OnceLock<AhoCorasick> = OnceLock::new();
    static EXTENDED_AC: OnceLock<AhoCorasick> = OnceLock::new();
    static UNION_AC: OnceLock<AhoCorasick> = OnceLock::new();

    match policy {
        SpokenStructurePolicy::Off => None,
        SpokenStructurePolicy::Basic => Some(BASIC_AC.get_or_init(|| {
            AhoCorasick::builder()
                .match_kind(MatchKind::LeftmostLongest)
                .ascii_case_insensitive(true)
                .build(BASIC_MARKERS.iter().map(|(phrase, _)| *phrase))
                .expect("basic marker automaton builds")
        })),
        SpokenStructurePolicy::Extended => Some(EXTENDED_AC.get_or_init(|| {
            AhoCorasick::builder()
                .match_kind(MatchKind::LeftmostLongest)
                .ascii_case_insensitive(true)
                .build(EXTENDED_MARKERS.iter().map(|(phrase, _)| *phrase))
                .expect("extended marker automaton builds")
        })),
        SpokenStructurePolicy::Union => Some(UNION_AC.get_or_init(|| {
            AhoCorasick::builder()
                .match_kind(MatchKind::LeftmostLongest)
                .ascii_case_insensitive(true)
                .build(
                    EXTENDED_MARKERS
                        .iter()
                        .chain(UNION_ONLY_MARKERS.iter())
                        .map(|(phrase, _)| *phrase),
                )
                .expect("union marker automaton builds")
        })),
    }
}

fn replace_paired_markers(input: &str, policy: SpokenStructurePolicy) -> String {
    if !contains_open_prefix_ascii(input) {
        return input.to_string();
    }
    let quote_pairs = [
        ("open double quote", "close double quote", "\"", "\""),
        ("open single quote", "close single quote", "'", "'"),
        ("open quote", "close quote", "\"", "\""),
    ];
    let output = quote_pairs
        .iter()
        .fold(input.to_string(), |text, (open, close, left, right)| {
            replace_bounded_pair(&text, open, close, left, right)
        });

    // Basic Voice Commands historically allowed unpaired parentheses. Preserve
    // that behavior in Union mode; Extended-only mode remains fail-closed.
    if policy == SpokenStructurePolicy::Extended {
        [
            ("open parenthesis", "close parenthesis", "(", ")"),
            ("open paren", "close paren", "(", ")"),
        ]
        .iter()
        .fold(output, |text, (open, close, left, right)| {
            replace_bounded_pair(&text, open, close, left, right)
        })
    } else {
        output
    }
}

fn replace_bounded_pair(input: &str, open: &str, close: &str, left: &str, right: &str) -> String {
    let lower = input.to_ascii_lowercase();
    let Some(open_start) = find_bounded_phrase(&lower, open, 0) else {
        return input.to_string();
    };
    let content_start = open_start + open.len();
    let Some(close_start) = find_bounded_phrase(&lower, close, content_start) else {
        return input.to_string();
    };
    let content = input[content_start..close_start].trim();
    if content.is_empty()
        || content.len() > MAX_PAIRED_CONTENT_CHARS
        || content.contains(['\n', '\r'])
    {
        return input.to_string();
    }
    let mut output = String::with_capacity(input.len());
    output.push_str(input[..open_start].trim_end());
    if !output.is_empty() && !output.ends_with([' ', '\n']) {
        output.push(' ');
    }
    output.push_str(left);
    output.push_str(content);
    output.push_str(right);
    let suffix = input[close_start + close.len()..].trim_start();
    if !suffix.is_empty() {
        output.push(' ');
        output.push_str(suffix);
    }
    output
}

fn replace_markers(input: &str, policy: SpokenStructurePolicy) -> String {
    let Some(ac) = marker_automaton(policy) else {
        return input.to_string();
    };
    // Fast path: SIMD Aho-Corasick scan skips ordinary prose with 0 extra allocations.
    if ac.find(input).is_none() {
        return input.to_string();
    }

    let lower = input.to_ascii_lowercase();
    let mut output = String::with_capacity(input.len());
    let mut index = 0;
    let mut changed = false;
    let mut used_extended_semantics = false;
    let mut capitalize_next = false;

    while index < input.len() {
        if !capitalize_next {
            match ac.find(&input[index..]) {
                None => {
                    output.push_str(&input[index..]);
                    break;
                }
                Some(m) if m.start() > 0 => {
                    let next_pos = index + m.start();
                    output.push_str(&input[index..next_pos]);
                    index = next_pos;
                }
                Some(_) => {}
            }
        }
        let Some((_, character)) = input[index..].char_indices().next() else {
            break;
        };
        let matched = marker_at(&lower, index, policy);
        if let Some((length, marker, extended_semantics)) = matched {
            changed = true;
            used_extended_semantics |= extended_semantics;
            capitalize_next = false;
            remove_auto_punctuation_before_marker(
                &mut output,
                &input[..index],
                marker,
                extended_semantics,
            );
            if matches!(marker, Marker::ScratchThat) {
                trim_inline_space(&mut output, extended_semantics);
                let deleted_started_uppercase = delete_previous_sentence(&mut output);
                index += length;
                index += scratch_that_suffix_len(&input[index..]);
                let has_following_text = input[index..]
                    .chars()
                    .next()
                    .is_some_and(|next| next != '\n' && next != '\r');
                if has_following_text {
                    if !output.is_empty() && !output.ends_with([' ', '\n']) {
                        output.push(' ');
                    }
                    capitalize_next = deleted_started_uppercase
                        && (output.is_empty()
                            || output
                                .trim_end_matches(' ')
                                .ends_with(['.', '!', '?', '\n']));
                }
            } else {
                apply_marker(&mut output, marker, extended_semantics);
                index += length;
                index += auto_punctuation_suffix_len(&input[index..], marker);
                if consumes_following_space(marker, extended_semantics)
                    && input[index..].starts_with(' ')
                {
                    index += 1;
                }
            }
        } else {
            if capitalize_next {
                if character.is_alphabetic() {
                    for upper in character.to_uppercase() {
                        output.push(upper);
                    }
                    capitalize_next = false;
                } else {
                    output.push(character);
                    if !matches!(character, '"' | '\'' | '(' | '[' | '“' | '‘') {
                        capitalize_next = false;
                    }
                }
            } else {
                output.push(character);
            }
            index += character.len_utf8();
        }
    }

    if changed && policy == SpokenStructurePolicy::Extended {
        output.trim().to_string()
    } else if changed && used_extended_semantics {
        output.trim_matches(' ').to_string()
    } else {
        output
    }
}

fn marker_at(
    lower: &str,
    index: usize,
    policy: SpokenStructurePolicy,
) -> Option<(usize, Marker, bool)> {
    let tables: &[(&[(&str, Marker)], bool)] = match policy {
        SpokenStructurePolicy::Off => &[],
        SpokenStructurePolicy::Basic => &[(BASIC_MARKERS, false)],
        SpokenStructurePolicy::Extended => &[(EXTENDED_MARKERS, true)],
        SpokenStructurePolicy::Union => &[(EXTENDED_MARKERS, true), (UNION_ONLY_MARKERS, false)],
    };

    for (markers, extended_semantics) in tables {
        for (phrase, marker) in *markers {
            if lower[index..].starts_with(phrase)
                && is_phrase_boundary(lower, index, phrase.len())
                && marker_allowed(lower, index, phrase)
            {
                return Some((phrase.len(), *marker, *extended_semantics));
            }
        }
    }
    None
}

fn apply_marker(output: &mut String, marker: Marker, extended_semantics: bool) {
    trim_inline_space(output, extended_semantics);
    match marker {
        Marker::Break(value) => {
            if extended_semantics {
                while output.ends_with('\n') && value == "\n\n" {
                    output.pop();
                }
            }
            output.push_str(value);
        }
        Marker::Punctuation(value) => {
            output.push_str(value);
            if extended_semantics {
                // Extended scanning consumes the source space after a marker.
                output.push(' ');
            }
        }
        Marker::Infix(value) => {
            if !output.is_empty() && !output.ends_with([' ', '\n']) {
                output.push(' ');
            }
            output.push_str(value);
            output.push(' ');
        }
        Marker::Tight(value) => output.push_str(value),
        Marker::OpenBracket(value) => {
            if !output.is_empty() && !output.ends_with('\n') {
                output.push(' ');
            }
            output.push_str(value);
        }
        Marker::CloseBracket(value) => output.push_str(value),
        Marker::ScratchThat => {
            let _ = delete_previous_sentence(output);
        }
    }
}

fn consumes_following_space(marker: Marker, extended_semantics: bool) -> bool {
    if extended_semantics {
        return true;
    }
    matches!(marker, Marker::Break(_) | Marker::OpenBracket(_))
}

fn trim_inline_space(output: &mut String, extended_semantics: bool) {
    if extended_semantics {
        while output.ends_with(' ') {
            output.pop();
        }
    } else if output.ends_with(' ') {
        output.pop();
    }
}

fn remove_auto_punctuation_before_marker(
    output: &mut String,
    input_prefix: &str,
    marker: Marker,
    extended_semantics: bool,
) {
    let Marker::Punctuation(spoken) = marker else {
        return;
    };
    let Some(spoken) = spoken.chars().next() else {
        return;
    };
    let Some(existing) = input_prefix.trim_end().chars().next_back() else {
        return;
    };
    if existing != spoken && !(is_terminal_punctuation(existing) && is_terminal_punctuation(spoken))
    {
        return;
    }

    trim_inline_space(output, extended_semantics);
    if output.ends_with(existing) {
        output.pop();
    }
}

fn auto_punctuation_suffix_len(suffix: &str, marker: Marker) -> usize {
    let Marker::Punctuation(spoken) = marker else {
        return 0;
    };
    let Some(spoken) = spoken.chars().next() else {
        return 0;
    };
    let Some(existing) = suffix.chars().next() else {
        return 0;
    };
    if existing == spoken || (is_terminal_punctuation(existing) && is_terminal_punctuation(spoken))
    {
        existing.len_utf8()
    } else {
        0
    }
}

fn marker_allowed(input_lower: &str, start: usize, phrase: &str) -> bool {
    if !matches!(phrase, "slash" | "forward slash") {
        return true;
    }

    // A failed explicit URL grammar must remain byte-for-byte unchanged.
    let trimmed = input_lower.trim_start();
    if trimmed.starts_with("url ") || trimmed.starts_with("web address ") {
        return false;
    }

    // The final CLI stage owns explicit inline `slash command <name>` cues.
    let after = input_lower[start + phrase.len()..].trim_start();
    !(after.starts_with("command")
        && after["command".len()..]
            .chars()
            .next()
            .is_none_or(|character| !character.is_alphanumeric()))
}

/// Consume ASR pause punctuation and horizontal spaces immediately following
/// `scratch that` (for example `, ` in `"Order apples, scratch that, order oranges."`).
fn scratch_that_suffix_len(suffix: &str) -> usize {
    let mut consumed = 0;
    for character in suffix.chars() {
        if matches!(
            character,
            ',' | '.' | ';' | ':' | '!' | '?' | '—' | '–' | '-' | '…'
        ) {
            consumed += character.len_utf8();
        } else {
            break;
        }
    }
    for character in suffix[consumed..].chars() {
        if character == ' ' {
            consumed += 1;
        } else {
            break;
        }
    }
    consumed
}

/// Delete back to the previous sentence boundary and report whether the removed
/// sentence began with an uppercase letter.
fn delete_previous_sentence(output: &mut String) -> bool {
    while output.ends_with(|character: char| character.is_whitespace()) {
        output.pop();
    }
    let boundary = output
        .char_indices()
        .rev()
        .find(|(_, character)| matches!(character, '.' | '!' | '?' | '\n'))
        .map(|(index, character)| index + character.len_utf8())
        .unwrap_or(0);
    let deleted_started_uppercase = output[boundary..]
        .chars()
        .find(|character| character.is_alphabetic())
        .is_some_and(char::is_uppercase);
    output.truncate(boundary);
    while output.ends_with(' ') {
        output.pop();
    }
    deleted_started_uppercase
}

fn is_terminal_punctuation(character: char) -> bool {
    matches!(character, '.' | '!' | '?')
}

fn find_bounded_phrase(haystack_lower: &str, phrase: &str, from: usize) -> Option<usize> {
    haystack_lower[from..]
        .match_indices(phrase)
        .find_map(|(offset, _)| {
            let start = from + offset;
            is_phrase_boundary(haystack_lower, start, phrase.len()).then_some(start)
        })
}

fn is_phrase_boundary(haystack: &str, start: usize, length: usize) -> bool {
    let before = haystack[..start].chars().next_back();
    let after = haystack[start + length..].chars().next();
    before.is_none_or(|character| !character.is_alphanumeric())
        && after.is_none_or(|character| !character.is_alphanumeric())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn policy_resolution_is_explicit() {
        assert_eq!(
            SpokenStructurePolicy::resolve(false, false),
            SpokenStructurePolicy::Off
        );
        assert_eq!(
            SpokenStructurePolicy::resolve(true, false),
            SpokenStructurePolicy::Basic
        );
        assert_eq!(
            SpokenStructurePolicy::resolve(false, true),
            SpokenStructurePolicy::Extended
        );
        assert_eq!(
            SpokenStructurePolicy::resolve(true, true),
            SpokenStructurePolicy::Union
        );
    }

    #[test]
    fn basic_mode_preserves_the_built_in_spoken_command_semantics() {
        assert_eq!(
            apply_spoken_structure(
                "hello comma world period new line bye",
                SpokenStructurePolicy::Basic,
            ),
            "hello, world.\nbye"
        );
        assert_eq!(
            apply_spoken_structure(
                "call open paren x close paren",
                SpokenStructurePolicy::Basic,
            ),
            "call (x)"
        );
        assert_eq!(
            apply_spoken_structure(
                "First sentence. Second sentence scratch that",
                SpokenStructurePolicy::Basic,
            ),
            "First sentence."
        );
    }

    #[test]
    fn extended_mode_formats_symbols_and_requires_paired_delimiters() {
        assert_eq!(
            apply_spoken_structure(
                "Say open quote ship it close quote period new paragraph Thanks exclamation mark",
                SpokenStructurePolicy::Extended,
            ),
            "Say \"ship it\".\n\nThanks!"
        );
        assert_eq!(
            apply_spoken_structure(
                "root forward slash users backslash george",
                SpokenStructurePolicy::Extended,
            ),
            "root/users\\george"
        );
        let unpaired = "Say open quote this stays literal";
        assert_eq!(
            apply_spoken_structure(unpaired, SpokenStructurePolicy::Extended),
            unpaired
        );
    }

    #[test]
    fn url_and_inline_cli_cues_remain_owned_by_their_authoritative_grammars() {
        for input in [
            "URL example dot com slash docs please",
            "web address example dot com forward slash docs please",
            "Use slash command chat",
        ] {
            assert_eq!(
                apply_spoken_structure(input, SpokenStructurePolicy::Extended),
                input
            );
        }
    }

    #[test]
    fn scratch_uses_boundaries_created_in_the_same_pass() {
        assert_eq!(
            apply_spoken_structure("one period two scratch that", SpokenStructurePolicy::Union,),
            "one."
        );
        assert_eq!(
            apply_spoken_structure(
                "hello new line world scratch that",
                SpokenStructurePolicy::Union,
            ),
            "hello\n"
        );
    }

    #[test]
    fn explicit_punctuation_wins_over_one_adjacent_asr_mark() {
        for (input, expected) in [
            ("I have one idea. period", "I have one idea."),
            ("Are we ready? question mark", "Are we ready?"),
            ("Are we ready. question mark.", "Are we ready?"),
            (
                "Count one comma, two comma, three period.",
                "Count one, two, three.",
            ),
            ("Really question mark exclamation mark", "Really?!"),
        ] {
            assert_eq!(
                apply_spoken_structure(input, SpokenStructurePolicy::Extended),
                expected
            );
        }
    }

    #[test]
    fn arbitration_does_not_cross_newlines_or_consume_more_than_one_mark() {
        assert_eq!(
            apply_spoken_structure("Ready?\nquestion mark", SpokenStructurePolicy::Extended,),
            "Ready?\n?"
        );
        assert_eq!(
            apply_spoken_structure("Ready?? question mark", SpokenStructurePolicy::Extended,),
            "Ready??"
        );
        assert_eq!(
            apply_spoken_structure("Wait… question mark", SpokenStructurePolicy::Extended,),
            "Wait…?"
        );
    }

    #[test]
    fn unicode_case_mapping_cannot_misalign_ascii_phrase_scanning() {
        assert_eq!(
            apply_spoken_structure("İstanbul period", SpokenStructurePolicy::Basic,),
            "İstanbul."
        );
    }

    #[test]
    fn over_limit_input_fails_closed() {
        let input = format!("{} period", "a".repeat(MAX_INPUT_BYTES));
        assert_eq!(
            apply_spoken_structure(&input, SpokenStructurePolicy::Union),
            input
        );
    }

    #[test]
    fn formatted_output_is_idempotent() {
        for input in [
            "Really question mark exclamation mark",
            "one period two",
            "root forward slash users",
        ] {
            let once = apply_spoken_structure(input, SpokenStructurePolicy::Extended);
            assert_eq!(
                apply_spoken_structure(&once, SpokenStructurePolicy::Extended),
                once
            );
        }
    }

    /// Built-in spoken commands run under the Basic policy, which is what the
    /// "Spoken formatting" switch selects when Smart Formatting is off.
    fn basic(input: &str) -> String {
        apply_spoken_structure(input, SpokenStructurePolicy::Basic)
    }

    #[test]
    fn off_policy_returns_text_unchanged() {
        let input = "say new line period now";
        assert_eq!(
            apply_spoken_structure(input, SpokenStructurePolicy::Off),
            input
        );
    }

    #[test]
    fn new_line_inserts_newline() {
        assert_eq!(basic("hello new line world"), "hello\nworld");
    }

    #[test]
    fn new_paragraph_inserts_double_newline() {
        assert_eq!(basic("first new paragraph second"), "first\n\nsecond");
    }

    #[test]
    fn new_paragraph_wins_over_new_line() {
        assert_eq!(basic("a new paragraph b"), "a\n\nb");
    }

    #[test]
    fn period_attaches_to_prior_word() {
        assert_eq!(basic("done period"), "done.");
    }

    #[test]
    fn comma_attaches_to_prior_word() {
        assert_eq!(basic("one comma two"), "one, two");
    }

    #[test]
    fn question_mark_attaches_to_prior_word() {
        assert_eq!(basic("really question mark"), "really?");
    }

    #[test]
    fn open_and_close_paren() {
        assert_eq!(basic("call open paren x close paren"), "call (x)");
    }

    #[test]
    fn built_in_phrases_match_case_insensitively() {
        assert_eq!(basic("hello New Line world"), "hello\nworld");
        assert_eq!(basic("done PERIOD"), "done.");
    }

    #[test]
    fn built_in_phrases_respect_word_boundaries() {
        assert_eq!(basic("newline"), "newline");
        assert_eq!(basic("periodic table"), "periodic table");
        assert_eq!(basic("commando"), "commando");
    }

    #[test]
    fn scratch_that_deletes_previous_sentence() {
        assert_eq!(
            basic("First sentence. Second sentence scratch that"),
            "First sentence."
        );
    }

    #[test]
    fn scratch_that_with_no_prior_delimiter_clears_buffer() {
        assert_eq!(basic("just one line scratch that"), "");
    }

    #[test]
    fn scratch_that_stops_at_newline() {
        assert_eq!(
            basic("line one new line line two scratch that"),
            "line one\n"
        );
    }

    #[test]
    fn scratch_that_consumes_asr_pause_punctuation_and_restores_sentence_start() {
        for policy in [SpokenStructurePolicy::Basic, SpokenStructurePolicy::Union] {
            assert_eq!(
                apply_spoken_structure(
                    "Order three apples, scratch that, order five oranges.",
                    policy,
                ),
                "Order five oranges."
            );
            assert_eq!(
                apply_spoken_structure(
                    "First sentence. Second sentence, scratch that, third sentence.",
                    policy,
                ),
                "First sentence. Third sentence."
            );
            assert_eq!(
                apply_spoken_structure("First sentence. Second sentence, scratch that.", policy,),
                "First sentence."
            );
            assert_eq!(
                apply_spoken_structure("Order three apples, scratch that.", policy),
                ""
            );
            assert_eq!(
                apply_spoken_structure(
                    "First sentence. Second, scratch that. Third sentence.",
                    policy,
                ),
                "First sentence. Third sentence."
            );
            assert_eq!(
                apply_spoken_structure(
                    "First sentence. Second, scratch that, third, scratch that, fourth.",
                    policy,
                ),
                "First sentence. Fourth."
            );
            assert_eq!(
                apply_spoken_structure("line one\nLine two, scratch that, line three.", policy),
                "line one\nLine three."
            );
            assert_eq!(
                apply_spoken_structure("just one line, scratch that, another line", policy),
                "another line"
            );
        }
    }

    #[test]
    fn empty_input_and_plain_prose_pass_through() {
        assert_eq!(basic(""), "");
        let input = "just a normal sentence with words";
        assert_eq!(basic(input), input);
    }

    #[test]
    fn multiple_commands_in_sequence() {
        assert_eq!(
            basic("hello comma world period new line bye"),
            "hello, world.\nbye"
        );
    }

    #[test]
    fn punctuation_commands_absorb_adjacent_model_auto_punctuation() {
        assert_eq!(basic("I have one idea. period"), "I have one idea.");
        assert_eq!(basic("Are we ready? question mark"), "Are we ready?");
        assert_eq!(basic("Are we ready. question mark."), "Are we ready?");
        assert_eq!(
            basic("Count one comma, two comma, three period."),
            "Count one, two, three."
        );
    }

    #[test]
    fn command_at_start_of_input_emits_the_mark() {
        assert_eq!(basic("period"), ".");
    }

    #[test]
    fn over_limit_input_is_returned_unchanged_under_basic() {
        let input = format!("{} period", "a".repeat(MAX_INPUT_BYTES));
        assert_eq!(basic(&input), input);
    }

    #[test]
    fn the_phrase_list_matches_the_basic_marker_table() {
        let table = BASIC_MARKERS
            .iter()
            .map(|(phrase, _)| *phrase)
            .collect::<Vec<_>>();
        assert_eq!(table, BASIC_COMMAND_PHRASES);
    }
}
