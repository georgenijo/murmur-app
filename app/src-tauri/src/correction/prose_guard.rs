//! Keeps vocabulary correction from rewriting ordinary English.
//!
//! `useContext` is spoken "use context", which people also say. A phrase made
//! only of ordinary words is rewritten only when its own sentence suggests
//! software: a technical word nearby, a code-shaped name, or grammar that only
//! fits a name ("into use effect"). Everything else stays as recognized.
//!
//! Used only with `MURMUR_EXPERIMENT_SAFE_VOCABULARY=1`.

use std::collections::HashSet;
use std::path::Path;
use std::sync::LazyLock;

use super::{context_tokens, ContextToken, CorrectionContext, DEVELOPER_REGISTERS};
use crate::learned_edits::{ordinary, stems, WORD_LIST};

/// Text read on each side of a phrase. A sentence is rarely longer.
const CONTEXT_BYTES: usize = 400;

/// Words that rarely appear outside software. One is enough.
const TECHNICAL_WORDS: &str = "api async backend boolean browser callback cli codebase compile \
    compiler component config constructor css daemon database debug debugger decoder dependency \
    deploy deployment docker endpoint enum exception frontend function git github handler html \
    http json kernel lint linter localhost middleware module mutex namespace null parameter \
    parser payload plugin prod query refactor regex render repo repository runtime schema sdk \
    serializer server sql stderr stdin stdout syntax terminal timeout token typescript ui \
    undefined url validator variable webhook websocket widget yaml";

/// Words software shares with ordinary English. One is enough in a technical app;
/// elsewhere two different ones are needed.
const SHARED_WORDS: &str = "app argument array batch block branch bug build cache call cast check \
    class clear client close code column command commit connection convert copy crash default \
    delete directory error event export fail failure fetch field file fix flag folder hook id \
    import index input install instance interface invalid issue key leak library line list load \
    log loop map memory merge method migrate migration model object open output package page \
    parse pass patch path pipeline pool port print process project property pull push read \
    record release remove rename replace request reset response restart retry return review \
    rewrite run save screen script service session set settings setup snapshot source stack \
    state store stream string suite switch table task test thread throw timer trigger type \
    update upgrade user value version warning window wrap write";

/// Verbs that start identifiers and are not also common nouns.
const NAME_VERBS: &[&str] = &[
    "add", "create", "delete", "fetch", "find", "get", "handle", "has", "is", "make", "parse",
    "read", "remove", "render", "send", "use", "validate", "write",
];
/// Words a plain verb cannot follow, so "into use effect" must be a name.
const BEFORE_A_NAME: &[&str] = &[
    "a", "an", "the", "this", "that", "our", "my", "your", "in", "into", "inside", "with",
    "without", "from", "of", "on", "for", "by", "via", "call", "calls", "called", "calling",
];
/// "Print it to standard error", but not "the standard error of the mean".
const BEFORE_A_STREAM: &[&str] = &["to", "from", "on", "via", "into"];

static TECHNICAL: LazyLock<HashSet<&str>> =
    LazyLock::new(|| TECHNICAL_WORDS.split_whitespace().collect());
static SHARED: LazyLock<HashSet<&str>> =
    LazyLock::new(|| SHARED_WORDS.split_whitespace().collect());

pub(super) struct ProseGuard {
    /// Spoken forms made only of ordinary words.
    risky: HashSet<String>,
    /// Vocabulary words that are not ordinary English, such as `kubernetes`.
    names: HashSet<String>,
}

impl ProseGuard {
    pub(super) fn new(spoken_forms: Vec<String>) -> Self {
        Self::with_word_list(spoken_forms, Path::new(WORD_LIST))
    }

    fn with_word_list(phrases: Vec<String>, list: &Path) -> Self {
        let words: Vec<String> = phrases
            .iter()
            .flat_map(|phrase| phrase.split_whitespace())
            .collect::<HashSet<_>>()
            .into_iter()
            .map(str::to_string)
            .collect();
        let flags = ordinary(&words, list);
        let names: HashSet<String> = words
            .into_iter()
            .zip(flags)
            .filter_map(|(word, ordinary)| (!ordinary).then_some(word))
            .collect();
        let risky = phrases
            .into_iter()
            .filter(|phrase| !phrase.split_whitespace().any(|word| names.contains(word)))
            .collect();
        Self { risky, names }
    }
}

/// The guard with one mutable piece of a transcript and the text around it.
#[derive(Clone, Copy)]
pub(super) struct Guarded<'a> {
    pub guard: &'a ProseGuard,
    pub context: CorrectionContext,
    pub before: &'a str,
    pub middle: &'a str,
    pub after: &'a str,
}

impl Guarded<'_> {
    /// Whether the exact phrase `text[start..end]` may be rewritten.
    pub(super) fn allows_exact(&self, start: usize, end: usize) -> bool {
        !self
            .guard
            .risky
            .contains(&self.middle[start..end].to_ascii_lowercase())
            || self.sounds_technical(start, end)
    }

    /// Whether `text[start..end]`, which only resembles `spoken`, may be
    /// rewritten. A plural is a different word, not a mishearing.
    pub(super) fn allows_similar(&self, start: usize, end: usize, spoken: &str) -> bool {
        let plural = self.middle[start..end]
            .to_ascii_lowercase()
            .strip_suffix('s')
            .is_some_and(|singular| singular == spoken);
        !plural && self.sounds_technical(start, end)
    }

    pub(super) fn sounds_technical(&self, start: usize, end: usize) -> bool {
        let (window, start, end) = self.window(start, end);
        let tokens = context_tokens(&window);
        let first = tokens.partition_point(|token| token.end <= start);
        let last = tokens.partition_point(|token| token.start < end);
        if first >= last {
            return false;
        }
        if names_by_grammar(&tokens, first, last) {
            return true;
        }
        let clause = tokens[first].clause;
        let mut shared: HashSet<&str> = HashSet::new();
        for (index, token) in tokens.iter().enumerate() {
            if token.clause != clause || (first..last).contains(&index) {
                continue;
            }
            if self.guard.names.contains(&token.lower)
                || is_code_shaped(&window[token.start..token.end])
            {
                return true;
            }
            for stem in stems(&token.lower) {
                if TECHNICAL.contains(stem.as_str()) {
                    return true;
                }
                if let Some(word) = SHARED.get(stem.as_str()) {
                    shared.insert(word);
                    break;
                }
            }
        }
        let technical_app =
            self.context.project_context || DEVELOPER_REGISTERS.contains(&self.context.register);
        shared.len() >= if technical_app { 1 } else { 2 }
    }

    /// Nearby text, and where the phrase sits in it.
    fn window(&self, start: usize, end: usize) -> (String, usize, usize) {
        let tail = |text: &str| {
            let mut from = text.len().saturating_sub(CONTEXT_BYTES);
            while !text.is_char_boundary(from) {
                from += 1;
            }
            text[from..].to_string()
        };
        let head = |text: &str| {
            let mut to = text.len().min(CONTEXT_BYTES);
            while !text.is_char_boundary(to) {
                to -= 1;
            }
            text[..to].to_string()
        };
        let mut window = tail(self.before) + &tail(&self.middle[..start]);
        let from = window.len();
        window.push_str(&self.middle[start..end]);
        let to = window.len();
        window.push_str(&head(&self.middle[end..]));
        window.push_str(&head(self.after));
        (window, from, to)
    }
}

fn names_by_grammar(tokens: &[ContextToken], first: usize, last: usize) -> bool {
    let Some(previous) = first
        .checked_sub(1)
        .map(|index| &tokens[index])
        .filter(|previous| previous.clause == tokens[first].clause)
    else {
        return false;
    };
    let previous = previous.lower.as_str();
    let phrase_start = tokens[first].lower.as_str();
    let of_follows = tokens.get(last).is_some_and(|next| next.lower == "of");
    (NAME_VERBS.contains(&phrase_start) && BEFORE_A_NAME.contains(&previous))
        || (phrase_start == "standard" && BEFORE_A_STREAM.contains(&previous) && !of_follows)
}

/// `retryPolicy`, `session_id`: nobody writes ordinary words like this.
fn is_code_shaped(word: &str) -> bool {
    word.trim_matches('_').contains('_')
        || word
            .as_bytes()
            .windows(2)
            .any(|pair| pair[0].is_ascii_lowercase() && pair[1].is_ascii_uppercase())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::TextRegister;

    fn guard(phrases: &[&str], ordinary: &str) -> ProseGuard {
        let directory = tempfile::tempdir().unwrap();
        let list = directory.path().join("words");
        std::fs::write(&list, ordinary.replace(' ', "\n")).unwrap();
        ProseGuard::with_word_list(phrases.iter().map(ToString::to_string).collect(), &list)
    }

    fn allows(guard: &ProseGuard, register: TextRegister, text: &str, phrase: &str) -> bool {
        let start = text.find(phrase).unwrap();
        Guarded {
            guard,
            context: CorrectionContext {
                register,
                project_context: false,
            },
            before: "",
            middle: text,
            after: "",
        }
        .allows_exact(start, start + phrase.len())
    }

    #[test]
    fn ordinary_phrases_need_a_technical_sentence() {
        let guard = guard(
            &["use context", "standard error"],
            "use context standard error",
        );
        for (text, phrase, technical, everyday) in [
            ("Readers use context to guess.", "use context", false, false),
            (
                "Render it after. Readers use context.",
                "use context",
                false,
                false,
            ),
            (
                "The component can use context here.",
                "use context",
                true,
                true,
            ),
            ("Move it into use context.", "use context", true, true),
            (
                "Give sessionStore the use context value.",
                "use context",
                true,
                true,
            ),
            ("The window should use context.", "use context", true, false),
            (
                "The window script should use context.",
                "use context",
                true,
                true,
            ),
            ("Send it to standard error.", "standard error", true, true),
            (
                "Due to standard error of the mean.",
                "standard error",
                false,
                false,
            ),
        ] {
            assert_eq!(
                allows(&guard, TextRegister::Technical, text, phrase),
                technical,
                "technical: {text}"
            );
            assert_eq!(
                allows(&guard, TextRegister::Everyday, text, phrase),
                everyday,
                "everyday: {text}"
            );
        }
    }

    #[test]
    fn a_phrase_with_an_unusual_word_is_always_a_name() {
        let named = guard(&["lang chain"], "chain");
        assert!(allows(
            &named,
            TextRegister::Everyday,
            "Try lang chain.",
            "lang chain"
        ));
        // Without a word list nothing is known to be unusual.
        let unknown = ProseGuard::with_word_list(
            vec!["lang chain".to_string()],
            Path::new("/nonexistent/words"),
        );
        assert!(!allows(
            &unknown,
            TextRegister::Everyday,
            "Try lang chain.",
            "lang chain"
        ));
    }

    #[test]
    fn a_plural_is_not_a_mishearing_and_long_unicode_text_is_safe() {
        let guard = guard(&["use effect"], "use effect");
        let text = format!(
            "{} render use effects {}",
            "é—".repeat(300),
            "é—".repeat(300)
        );
        let start = text.find("use effects").unwrap();
        let around = Guarded {
            guard: &guard,
            context: CorrectionContext::default(),
            before: "",
            middle: &text,
            after: "",
        };
        assert!(!around.allows_similar(start, start + 11, "use effect"));
        assert!(around.allows_similar(start, start + 11, "use affect"));
    }
}
