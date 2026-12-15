//! Deterministic spoken CLI recognition and canonical formatting.
//!
//! Activation is deliberately conservative: an utterance must start with an
//! explicit command trigger, start with a known tool plus command-shaped
//! evidence, or come from a profile that explicitly enables CLI formatting.
//! Text that does not activate is returned byte-for-byte unchanged.

use aho_corasick::AhoCorasick;
use std::collections::HashMap;
use std::sync::OnceLock;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum CliFormattingMode {
    Auto,
    Enabled,
    Disabled,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct Alias {
    spoken: Vec<String>,
    written: String,
}

/// Local, in-memory command lexicon. Built-ins cover common CLI spellings;
/// project vocabulary and approved user mappings can extend it without adding
/// whole-command templates to the formatter.
#[derive(Debug, Clone, Default)]
pub(crate) struct CliLexicon {
    aliases: Vec<Alias>,
    by_first: HashMap<String, Vec<usize>>,
}

const BUILTIN_ALIASES: &[(&str, &str)] = &[
    ("n p m", "npm"),
    ("n p x", "npx"),
    ("p n p m", "pnpm"),
    ("node js", "node"),
    ("cc usage", "ccusage"),
    ("create vite", "create-vite"),
    ("react typescript", "react-ts"),
    ("test threads", "test-threads"),
    ("tauri", "tauri"),
    ("type script", "typescript"),
    ("java script", "javascript"),
    ("zero", "0"),
    ("one", "1"),
    ("two", "2"),
    ("three", "3"),
    ("four", "4"),
    ("five", "5"),
    ("six", "6"),
    ("seven", "7"),
    ("eight", "8"),
    ("nine", "9"),
    ("ten", "10"),
];

const KNOWN_TOOLS: &[&str] = &[
    "npm", "npx", "pnpm", "yarn", "bun", "git", "cargo", "rustup", "docker", "kubectl", "node",
    "deno", "python", "python3", "pip", "pip3", "go", "make", "cmake", "curl", "wget",
];

const PROSE_MARKERS: &[&str] = &[
    "and", "are", "can", "does", "has", "helps", "is", "makes", "means", "provides", "should",
    "then", "uses", "was", "will",
];

const INLINE_REFERENCE_STOPWORDS: &[&str] = &[
    "a",
    "about",
    "an",
    "and",
    "are",
    "as",
    "behavior",
    "can",
    "character",
    "commands",
    "does",
    "example",
    "examples",
    "for",
    "format",
    "formatting",
    "has",
    "in",
    "is",
    "means",
    "name",
    "names",
    "of",
    "on",
    "or",
    "reference",
    "references",
    "should",
    "support",
    "symbol",
    "syntax",
    "the",
    "to",
    "uses",
    "was",
    "will",
    "with",
    "without",
    "word",
    "words",
];

const MAX_INLINE_COMMAND_WORDS: usize = 8;

impl CliLexicon {
    pub(crate) fn from_context(
        prompt: Option<&str>,
        approved_mappings: &[(String, String)],
    ) -> Self {
        static BUILTIN_PARSED: OnceLock<Vec<Alias>> = OnceLock::new();
        let builtins = BUILTIN_PARSED.get_or_init(|| {
            let mut out = Vec::with_capacity(BUILTIN_ALIASES.len());
            for (spoken, written) in BUILTIN_ALIASES {
                add_alias(&mut out, spoken, written);
            }
            out
        });

        let mut aliases = Vec::with_capacity(approved_mappings.len() + builtins.len() + 64);

        // Approved mappings are supplied by the caller (live dictation passes
        // none; the evaluation harness passes its fixture aliases). Only
        // atom-like replacements are useful as lexicon entries.
        for (spoken, written) in approved_mappings {
            if is_shell_atom(written) {
                add_alias(&mut aliases, spoken, written);
            }
        }

        // CLI-specific aliases win over generic project casing (for example the
        // project vocabulary writes `Tauri`, while an npm script is `tauri`).
        aliases.extend(builtins.iter().cloned());

        // Project/code-vocabulary terms are already captured in the immutable
        // recording context. Derive a spoken form for structured identifiers.
        if let Some(prompt) = prompt {
            for term in prompt.split_whitespace() {
                add_term_alias(&mut aliases, term);
            }
        }

        aliases.sort_by_key(|alias| std::cmp::Reverse(alias.spoken.len()));
        // Deduplicate by spoken form (first wins) using borrowed slice keys,
        // avoiding O(N^2) collision checks when many terms share a first word.
        let mut keep = vec![false; aliases.len()];
        {
            let mut seen: std::collections::HashSet<&[String]> =
                std::collections::HashSet::with_capacity(aliases.len());
            for (idx, alias) in aliases.iter().enumerate() {
                if !alias.spoken.is_empty() && seen.insert(alias.spoken.as_slice()) {
                    keep[idx] = true;
                }
            }
        }
        let mut keep_iter = keep.into_iter();
        aliases.retain(|_| keep_iter.next().unwrap_or(false));
        let mut by_first: HashMap<String, Vec<usize>> = HashMap::with_capacity(aliases.len());
        for (idx, alias) in aliases.iter().enumerate() {
            if let Some(first) = alias.spoken.first() {
                by_first.entry(first.clone()).or_default().push(idx);
            }
        }
        Self { aliases, by_first }
    }

    #[cfg(test)]
    fn builtins() -> Self {
        Self::from_context(None, &[])
    }

    fn resolve(&self, words: &[String], start: usize) -> Option<(&str, usize)> {
        let first_word = words.get(start)?;
        let indices = if first_word.bytes().all(|b| !b.is_ascii_uppercase()) {
            self.by_first.get(first_word.as_str())?
        } else {
            let lower = first_word.to_ascii_lowercase();
            self.by_first.get(lower.as_str())?
        };
        indices.iter().find_map(|&idx| {
            let alias = &self.aliases[idx];
            let end = start.checked_add(alias.spoken.len())?;
            if end > words.len() {
                return None;
            }
            words[start..end]
                .iter()
                .zip(&alias.spoken)
                .all(|(actual, expected)| actual.eq_ignore_ascii_case(expected))
                .then_some((alias.written.as_str(), alias.spoken.len()))
        })
    }
}

fn add_alias(aliases: &mut Vec<Alias>, spoken: &str, written: &str) {
    let spoken = spoken
        .split_whitespace()
        .map(|word| word.to_ascii_lowercase())
        .collect::<Vec<_>>();
    let written = written.trim();
    if !spoken.is_empty() && !written.is_empty() {
        aliases.push(Alias {
            spoken,
            written: written.to_string(),
        });
    }
}

fn add_term_alias(aliases: &mut Vec<Alias>, term: &str) {
    let term = term.trim_matches(|ch: char| ch == ',' || ch == ';');
    if term.is_empty() || !is_shell_atom(term) {
        return;
    }
    let spoken = derive_spoken_form(term);
    if !spoken.is_empty() {
        add_alias(aliases, &spoken, term);
    }
}

fn is_shell_atom(value: &str) -> bool {
    let value = value.trim();
    !value.is_empty()
        && !value.chars().any(char::is_whitespace)
        && value
            .chars()
            .all(|ch| ch.is_alphanumeric() || "_-./:@".contains(ch))
}

fn derive_spoken_form(written: &str) -> String {
    let mut out = String::new();
    let mut previous: Option<char> = None;
    for ch in written.chars() {
        let separator = match ch {
            '_' | '-' => Some(" "),
            '/' => Some(" slash "),
            '.' => Some(" dot "),
            ':' => Some(" colon "),
            '@' => Some(" at "),
            _ => None,
        };
        if let Some(separator) = separator {
            out.push_str(separator);
            previous = None;
            continue;
        }
        if ch.is_uppercase()
            && previous.is_some_and(|prev| prev.is_lowercase() || prev.is_numeric())
        {
            out.push(' ');
        }
        out.extend(ch.to_lowercase());
        previous = Some(ch);
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Canonicalize one likely command. Non-activated input is returned exactly as
/// received, including whitespace and Unicode surface forms.
pub(crate) fn canonicalize_cli(
    input: &str,
    mode: CliFormattingMode,
    lexicon: &CliLexicon,
) -> String {
    if input
        .as_bytes()
        .iter()
        .any(|byte| matches!(byte, b'\n' | b'\r'))
    {
        return canonicalize_lines(input, mode, lexicon);
    }
    canonicalize_line(input, mode, lexicon)
}

/// Return whether any physical line activates the CLI grammar.
///
/// This is shared with earlier prose stages so an already-canonical command
/// (whose formatted output would compare equal) still bypasses prose rules.
pub(crate) fn is_cli_utterance(input: &str, mode: CliFormattingMode, lexicon: &CliLexicon) -> bool {
    input
        .split(['\n', '\r'])
        .filter(|line| !line.trim().is_empty())
        .any(|line| {
            let words = line
                .split_whitespace()
                .map(str::to_string)
                .collect::<Vec<_>>();
            cli_activation(&words, mode, lexicon).is_some()
        })
}

/// Keep physical line endings as immutable command-span boundaries. This also
/// preserves newlines produced by the earlier voice-command stage and makes an
/// already-canonical multiline command idempotent.
fn canonicalize_lines(input: &str, mode: CliFormattingMode, lexicon: &CliLexicon) -> String {
    let mut output = String::with_capacity(input.len());
    let mut start = 0;
    let bytes = input.as_bytes();
    let mut index = 0;
    while index < bytes.len() {
        if !matches!(bytes[index], b'\n' | b'\r') {
            index += 1;
            continue;
        }
        output.push_str(&canonicalize_line(&input[start..index], mode, lexicon));
        if bytes[index] == b'\r' && bytes.get(index + 1) == Some(&b'\n') {
            output.push_str("\r\n");
            index += 2;
        } else {
            output.push(bytes[index] as char);
            index += 1;
        }
        start = index;
    }
    output.push_str(&canonicalize_line(&input[start..], mode, lexicon));
    output
}

fn canonicalize_line(input: &str, mode: CliFormattingMode, lexicon: &CliLexicon) -> String {
    let inline_formatted = canonicalize_inline_slash_commands(input, lexicon);
    let mut words = inline_formatted
        .split_whitespace()
        .map(str::to_string)
        .collect::<Vec<_>>();
    let Some(trigger_words) = cli_activation(&words, mode, lexicon) else {
        return inline_formatted;
    };
    if trigger_words > 0 {
        words.drain(0..trigger_words);
    }

    strip_sentence_punctuation(&mut words);
    let formatted = format_words(&words, lexicon);
    apply_command_idioms(formatted)
}

#[derive(Debug)]
struct InlineToken {
    start: usize,
    end: usize,
    core_start: usize,
    core_end: usize,
    clean: String,
}

fn canonicalize_inline_slash_commands(input: &str, lexicon: &CliLexicon) -> String {
    static SLASH_AC: OnceLock<AhoCorasick> = OnceLock::new();
    let ac = SLASH_AC.get_or_init(|| {
        AhoCorasick::builder()
            .ascii_case_insensitive(true)
            .build(["slash"])
            .expect("slash trigger automaton builds")
    });
    if ac.find(input).is_none() {
        return input.to_string();
    }
    let tokens = inline_tokens(input);
    let words = tokens
        .iter()
        .map(|token| token.clean.clone())
        .collect::<Vec<_>>();
    let mut replacements = Vec::new();
    let mut index = 0;

    while index < tokens.len() {
        let trigger_len = inline_slash_trigger_len(input, &tokens, index);
        if trigger_len == 0 {
            index += 1;
            continue;
        }
        let name_start = index + trigger_len;
        let Some((name, consumed)) =
            resolve_inline_command_name(input, &tokens, &words, name_start, lexicon)
        else {
            index += trigger_len;
            continue;
        };
        let name_prefix = &input[tokens[name_start].start..tokens[name_start].core_start];
        replacements.push((
            tokens[index].core_start,
            tokens[name_start + consumed - 1].core_end,
            format!("{name_prefix}/{name}"),
        ));
        index = name_start + consumed;
    }

    if replacements.is_empty() {
        return input.to_string();
    }
    let mut output = String::with_capacity(input.len());
    let mut cursor = 0;
    for (start, end, replacement) in replacements {
        output.push_str(&input[cursor..start]);
        output.push_str(&replacement);
        cursor = end;
    }
    output.push_str(&input[cursor..]);
    output
}

fn inline_tokens(input: &str) -> Vec<InlineToken> {
    let mut tokens = Vec::new();
    let mut start = None;
    for (index, ch) in input.char_indices() {
        if ch.is_whitespace() {
            if let Some(start) = start.take() {
                if let Some(token) = inline_token(input, start, index) {
                    tokens.push(token);
                }
            }
        } else if start.is_none() {
            start = Some(index);
        }
    }
    if let Some(start) = start {
        if let Some(token) = inline_token(input, start, input.len()) {
            tokens.push(token);
        }
    }
    tokens
}

fn inline_token(input: &str, start: usize, end: usize) -> Option<InlineToken> {
    let raw = &input[start..end];
    let is_core = |ch: char| ch.is_alphanumeric() || matches!(ch, '-' | '_');
    let core_start_offset = raw
        .char_indices()
        .find_map(|(index, ch)| is_core(ch).then_some(index))?;
    let core_end_offset = raw
        .char_indices()
        .rev()
        .find_map(|(index, ch)| is_core(ch).then_some(index + ch.len_utf8()))?;
    let core_start = start + core_start_offset;
    let core_end = start + core_end_offset;
    Some(InlineToken {
        start,
        end,
        core_start,
        core_end,
        clean: input[core_start..core_end].to_string(),
    })
}

fn inline_slash_trigger_len(input: &str, tokens: &[InlineToken], index: usize) -> usize {
    let trigger_len = if inline_starts_with(tokens, index, &["slash", "command", "named"])
        || inline_starts_with(tokens, index, &["slash", "command", "called"])
    {
        3
    } else if inline_starts_with(tokens, index, &["forward", "slash", "command", "named"])
        || inline_starts_with(tokens, index, &["forward", "slash", "command", "called"])
    {
        4
    } else if inline_starts_with(tokens, index, &["slash", "command"]) {
        2
    } else if inline_starts_with(tokens, index, &["forward", "slash", "command"]) {
        3
    } else {
        return 0;
    };
    let trigger_end = index + trigger_len;
    if tokens[index..trigger_end]
        .iter()
        .enumerate()
        .all(|(offset, token)| {
            token.core_end == token.end
                && (offset == 0 || token.core_start == token.start)
                && !input[token.core_start..token.core_end].is_empty()
        })
    {
        trigger_len
    } else {
        0
    }
}

fn resolve_inline_command_name(
    input: &str,
    tokens: &[InlineToken],
    words: &[String],
    start: usize,
    lexicon: &CliLexicon,
) -> Option<(String, usize)> {
    let first = tokens.get(start)?;
    let first_clean = clean_detection_word(&first.clean);
    let explicitly_named = tokens.get(start.saturating_sub(1)).is_some_and(|token| {
        matches!(
            clean_detection_word(&token.clean).as_str(),
            "named" | "called"
        )
    });
    if !explicitly_named && INLINE_REFERENCE_STOPWORDS.contains(&first_clean.as_str()) {
        return None;
    }

    if let Some((written, consumed)) = lexicon.resolve(words, start) {
        if consumed <= MAX_INLINE_COMMAND_WORDS
            && is_slash_command_name(written)
            && inline_name_tokens_are_contiguous(input, tokens, start, consumed)
        {
            return Some((written.to_string(), consumed));
        }
    }

    if !is_slash_command_component(&first.clean) {
        return None;
    }
    let mut name = first.clean.clone();
    let mut consumed = 1;
    while consumed + 1 < MAX_INLINE_COMMAND_WORDS
        && start + consumed + 1 < tokens.len()
        && matches!(
            clean_detection_word(&tokens[start + consumed].clean).as_str(),
            "dash" | "hyphen"
        )
        && is_slash_command_component(&tokens[start + consumed + 1].clean)
        && inline_name_tokens_are_contiguous(input, tokens, start + consumed, 2)
    {
        name.push('-');
        name.push_str(&tokens[start + consumed + 1].clean);
        consumed += 2;
    }
    is_slash_command_name(&name).then_some((name, consumed))
}

fn inline_name_tokens_are_contiguous(
    input: &str,
    tokens: &[InlineToken],
    start: usize,
    consumed: usize,
) -> bool {
    let Some(slice) = tokens.get(start..start.saturating_add(consumed)) else {
        return false;
    };
    slice.iter().enumerate().all(|(offset, token)| {
        (offset == 0 || token.core_start == token.start)
            && (offset + 1 == consumed || token.core_end == token.end)
            && !input[token.core_start..token.core_end].is_empty()
    })
}

fn is_slash_command_component(value: &str) -> bool {
    !value.is_empty()
        && value
            .chars()
            .all(|ch| ch.is_alphanumeric() || matches!(ch, '-' | '_'))
}

fn is_slash_command_name(value: &str) -> bool {
    value.chars().next().is_some_and(char::is_alphanumeric)
        && value
            .chars()
            .all(|ch| ch.is_alphanumeric() || matches!(ch, '-' | '_' | ':' | '.'))
}

fn inline_starts_with(tokens: &[InlineToken], index: usize, expected: &[&str]) -> bool {
    let Some(slice) = tokens.get(index..index.saturating_add(expected.len())) else {
        return false;
    };
    slice
        .iter()
        .zip(expected)
        .all(|(actual, expected)| actual.clean.eq_ignore_ascii_case(expected))
}

/// Return the number of explicit trigger words to strip when activated.
fn cli_activation(
    words: &[String],
    mode: CliFormattingMode,
    lexicon: &CliLexicon,
) -> Option<usize> {
    if words.is_empty() {
        return None;
    }
    let trigger_words = explicit_trigger_len(words);
    if trigger_words > 0 {
        return (words.len() > trigger_words).then_some(trigger_words);
    }
    match mode {
        CliFormattingMode::Disabled => None,
        CliFormattingMode::Enabled => profile_activation(words, lexicon).then_some(0),
        CliFormattingMode::Auto => automatic_activation(words, lexicon).then_some(0),
    }
}

fn explicit_trigger_len(words: &[String]) -> usize {
    if starts_with(words, &["terminal", "command"]) || starts_with(words, &["shell", "command"]) {
        2
    } else if starts_with(words, &["command"]) {
        1
    } else {
        0
    }
}

fn automatic_activation(words: &[String], lexicon: &CliLexicon) -> bool {
    let Some((tool, consumed)) = known_tool(words, lexicon) else {
        return false;
    };
    let remainder = &words[consumed..];
    if remainder.is_empty() {
        return false;
    }
    let next = clean_detection_word(&remainder[0]);
    if PROSE_MARKERS.contains(&next.as_str())
        || remainder
            .iter()
            .skip(1)
            .map(|word| clean_detection_word(word))
            .any(|word| PROSE_MARKERS.contains(&word.as_str()))
    {
        return false;
    }
    contains_spoken_syntax(remainder)
        || remainder.iter().any(|word| {
            word.contains('-') || word.contains('/') || word.contains('@') || word.contains('=')
        })
        || known_action(tool, &next)
        || matches!(tool, "npx" | "pnpm" | "yarn" | "bun")
}

fn profile_activation(words: &[String], lexicon: &CliLexicon) -> bool {
    if automatic_activation(words, lexicon) {
        return true;
    }
    if words.len() < 2 {
        return false;
    }
    // Enabling a CLI profile is an explicit user choice to treat a multi-token
    // utterance as command text. The formatter still applies only bounded token
    // and symbol rules; it never performs a free-form prose rewrite.
    true
}

fn known_tool<'a>(words: &[String], lexicon: &'a CliLexicon) -> Option<(&'a str, usize)> {
    if let Some((resolved, consumed)) = lexicon.resolve(words, 0) {
        if KNOWN_TOOLS.contains(&resolved) {
            return Some((resolved, consumed));
        }
    }
    let first = clean_detection_word(words.first()?);
    KNOWN_TOOLS
        .iter()
        .find(|tool| **tool == first)
        .map(|tool| (*tool, 1))
}

fn known_action(tool: &str, action: &str) -> bool {
    let actions: &[&str] = match tool {
        "npm" | "pnpm" | "yarn" | "bun" => &[
            "add", "audit", "build", "exec", "install", "publish", "remove", "run", "start",
            "test", "update",
        ],
        "git" => &[
            "add",
            "bisect",
            "branch",
            "checkout",
            "cherry-pick",
            "clone",
            "commit",
            "diff",
            "fetch",
            "log",
            "merge",
            "pull",
            "push",
            "rebase",
            "remote",
            "reset",
            "restore",
            "revert",
            "show",
            "stash",
            "status",
            "switch",
            "tag",
        ],
        "cargo" => &[
            "add", "bench", "build", "check", "clean", "clippy", "doc", "fix", "fmt", "install",
            "metadata", "new", "publish", "remove", "run", "test", "tree", "update",
        ],
        "docker" => &[
            "build",
            "compose",
            "container",
            "exec",
            "image",
            "inspect",
            "login",
            "logs",
            "network",
            "ps",
            "pull",
            "push",
            "run",
            "stop",
            "tag",
            "volume",
        ],
        "kubectl" => &[
            "apply",
            "config",
            "create",
            "delete",
            "describe",
            "edit",
            "exec",
            "explain",
            "get",
            "logs",
            "patch",
            "port-forward",
            "rollout",
            "scale",
            "set",
            "top",
            "wait",
        ],
        "rustup" => &[
            "component",
            "default",
            "doc",
            "install",
            "override",
            "run",
            "show",
            "target",
            "toolchain",
            "update",
        ],
        "go" => &[
            "build", "clean", "env", "fmt", "generate", "get", "install", "list", "mod", "run",
            "test", "tool", "version", "vet", "work",
        ],
        _ => &[],
    };
    actions.contains(&action)
}

fn contains_spoken_syntax(words: &[String]) -> bool {
    (0..words.len()).any(|index| {
        starts_with_at(words, index, &["at", "latest"])
            || starts_with_at(words, index, &["dash"])
            || starts_with_at(words, index, &["slash"])
            || starts_with_at(words, index, &["dot"])
            || starts_with_at(words, index, &["colon"])
            || starts_with_at(words, index, &["equals"])
            || starts_with_at(words, index, &["pipe"])
            || starts_with_at(words, index, &["redirect"])
            || starts_with_at(words, index, &["double", "quote"])
            || starts_with_at(words, index, &["single", "quote"])
            || starts_with_at(words, index, &["new", "line"])
    })
}

fn strip_sentence_punctuation(words: &mut [String]) {
    let Some(last) = words.last_mut() else {
        return;
    };
    if last.len() > 1
        && last.chars().last().is_some_and(|ch| {
            matches!(ch, ',' | ';' | '?' | '!') || (ch == '.' && !last.contains('/'))
        })
    {
        last.pop();
    }
}

#[derive(Default)]
struct CommandBuilder {
    output: String,
}

impl CommandBuilder {
    fn word(&mut self, word: &str) {
        if word.is_empty() {
            return;
        }
        let joined = self
            .output
            .chars()
            .last()
            .is_some_and(|ch| matches!(ch, ' ' | '\n' | '/' | '.' | ':' | '@' | '='));
        if !self.output.is_empty() && !joined {
            self.output.push(' ');
        }
        self.output.push_str(word);
    }

    fn attached(&mut self, value: &str) {
        while self.output.ends_with(' ') {
            self.output.pop();
        }
        self.output.push_str(value);
    }

    fn operator(&mut self, value: &str) {
        while self.output.ends_with(' ') {
            self.output.pop();
        }
        if !self.output.is_empty() && !self.output.ends_with('\n') {
            self.output.push(' ');
        }
        self.output.push_str(value);
        self.output.push(' ');
    }

    fn newline(&mut self) {
        while self.output.ends_with(' ') {
            self.output.pop();
        }
        if !self.output.is_empty() && !self.output.ends_with('\n') {
            self.output.push('\n');
        }
    }

    fn finish(mut self) -> String {
        while self.output.ends_with(' ') {
            self.output.pop();
        }
        self.output
    }
}

fn format_words(words: &[String], lexicon: &CliLexicon) -> String {
    let mut out = CommandBuilder::default();
    let mut index = 0;
    while index < words.len() {
        if starts_with_at(words, index, &["new", "line"])
            || starts_with_at(words, index, &["next", "line"])
        {
            out.newline();
            index += 2;
            continue;
        }
        if let Some((quote, trigger_len)) = quote_trigger(words, index) {
            if let Some((content, consumed)) = quoted_content(words, index + trigger_len, quote) {
                out.word(&format!("{quote}{content}{quote}"));
                index += trigger_len + consumed;
                continue;
            }
        }
        if starts_with_at(words, index, &["pipe"]) {
            out.operator("|");
            index += 1;
            continue;
        }
        if starts_with_at(words, index, &["append", "redirect"])
            || starts_with_at(words, index, &["append", "to"])
        {
            out.operator(">>");
            index += 2;
            continue;
        }
        if starts_with_at(words, index, &["redirect", "to"])
            || starts_with_at(words, index, &["greater", "than"])
        {
            out.operator(">");
            index += 2;
            continue;
        }
        if starts_with_at(words, index, &["less", "than"])
            || starts_with_at(words, index, &["redirect", "from"])
        {
            out.operator("<");
            index += 2;
            continue;
        }
        if starts_with_at(words, index, &["equals"]) || starts_with_at(words, index, &["equal"]) {
            out.attached("=");
            index += 1;
            continue;
        }
        if starts_with_at(words, index, &["slash"])
            || starts_with_at(words, index, &["forward", "slash"])
        {
            out.attached("/");
            index += usize::from(words[index].eq_ignore_ascii_case("forward")) + 1;
            continue;
        }
        if starts_with_at(words, index, &["dot"]) || starts_with_at(words, index, &["period"]) {
            out.attached(".");
            index += 1;
            continue;
        }
        if starts_with_at(words, index, &["colon"]) {
            out.attached(":");
            index += 1;
            continue;
        }
        if starts_with_at(words, index, &["at"])
            && index + 1 < words.len()
            && is_version_word(&words[index + 1])
        {
            out.attached("@");
            index += 1;
            continue;
        }
        if starts_with_at(words, index, &["dash", "dash"]) {
            if index + 2 >= words.len() || words[index + 2].eq_ignore_ascii_case("dash") {
                out.word("--");
                index += 2;
                continue;
            }
            let (flag, consumed) = resolve_atom(words, index + 2, lexicon);
            let (flag, extra) = continue_long_flag(words, index + 2 + consumed, flag, lexicon);
            out.word(&format!("--{flag}"));
            index += 2 + consumed + extra;
            continue;
        }
        if starts_with_at(words, index, &["dash"]) && index + 1 < words.len() {
            let (flag, consumed) = resolve_atom(words, index + 1, lexicon);
            let (prefix, flag, consumed) = if flag.chars().count() == 1 {
                ("-", flag, consumed)
            } else {
                let (flag, extra) = continue_long_flag(words, index + 1 + consumed, flag, lexicon);
                ("--", flag, consumed + extra)
            };
            out.word(&format!("{prefix}{flag}"));
            index += 1 + consumed;
            continue;
        }
        let (atom, consumed) = resolve_atom(words, index, lexicon);
        let atom = if index == 0
            && KNOWN_TOOLS
                .iter()
                .any(|tool| atom.eq_ignore_ascii_case(tool))
        {
            atom.to_ascii_lowercase()
        } else {
            atom
        };
        out.word(&atom);
        index += consumed;
    }
    out.finish()
}

/// Extend a long flag across spoken single dashes: `dash dash save dash dev`
/// is `--save-dev`, and `dash dash force dash with dash lease` is
/// `--force-with-lease`. A segment joins only when it is a word of three or
/// more characters that starts with a letter. One- and two-letter segments
/// are short-option clusters (`--amend -m`, `--rm -it`), and `dash dash`
/// always starts a new flag. Returns the flag and the words consumed from
/// `index`.
fn continue_long_flag(
    words: &[String],
    mut index: usize,
    mut flag: String,
    lexicon: &CliLexicon,
) -> (String, usize) {
    const MIN_SEGMENT_CHARS: usize = 3;
    let mut extra = 0;
    while starts_with_at(words, index, &["dash"])
        && words
            .get(index + 1)
            .is_some_and(|next| !next.eq_ignore_ascii_case("dash"))
    {
        let (segment, consumed) = resolve_atom(words, index + 1, lexicon);
        if segment.chars().count() < MIN_SEGMENT_CHARS
            || !segment.starts_with(|ch: char| ch.is_ascii_alphabetic())
            || !segment
                .chars()
                .all(|ch| ch.is_ascii_alphanumeric() || ch == '-')
        {
            break;
        }
        flag.push('-');
        flag.push_str(&segment);
        index += 1 + consumed;
        extra += 1 + consumed;
    }
    (flag, extra)
}

fn resolve_atom(words: &[String], index: usize, lexicon: &CliLexicon) -> (String, usize) {
    lexicon
        .resolve(words, index)
        .map(|(written, consumed)| (written.to_string(), consumed))
        .unwrap_or_else(|| (words[index].clone(), 1))
}

fn apply_command_idioms(command: String) -> String {
    command
        .lines()
        .map(|line| {
            let mut words = line
                .split_whitespace()
                .map(str::to_string)
                .collect::<Vec<_>>();
            if words.len() >= 4 && words[0] == "npx" && words[1].starts_with("create-vite") {
                let flag = words[2..]
                    .iter()
                    .position(|word| word.starts_with('-'))
                    .map(|position| position + 2)
                    .unwrap_or(words.len());
                if flag > 3 {
                    let app_name = words[2..flag].join("-");
                    words.splice(2..flag, [app_name]);
                }
            }
            words.join(" ")
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn quote_trigger(words: &[String], index: usize) -> Option<(char, usize)> {
    if starts_with_at(words, index, &["double", "quote"])
        || starts_with_at(words, index, &["open", "quote"])
    {
        Some(('"', 2))
    } else if starts_with_at(words, index, &["single", "quote"]) {
        Some(('\'', 2))
    } else if starts_with_at(words, index, &["quote"]) {
        Some(('"', 1))
    } else {
        None
    }
}

fn quoted_content(words: &[String], start: usize, quote: char) -> Option<(String, usize)> {
    let mut index = start;
    let mut content = Vec::new();
    while index < words.len() {
        let closing = match quote {
            '\'' => starts_with_at(words, index, &["single", "quote"]),
            _ => {
                starts_with_at(words, index, &["double", "quote"])
                    || starts_with_at(words, index, &["close", "quote"])
                    || starts_with_at(words, index, &["quote"])
            }
        };
        if closing {
            let closing_len = if words[index].eq_ignore_ascii_case("quote") {
                1
            } else {
                2
            };
            return Some((content.join(" "), index - start + closing_len));
        }
        content.push(words[index].clone());
        index += 1;
    }
    None
}

fn is_version_word(word: &str) -> bool {
    let word = clean_detection_word(word);
    matches!(
        word.as_str(),
        "latest" | "next" | "beta" | "canary" | "stable"
    ) || word.chars().next().is_some_and(|ch| ch.is_ascii_digit())
}

fn clean_detection_word(word: &str) -> String {
    word.trim_matches(|ch: char| !ch.is_alphanumeric() && ch != '-' && ch != '_')
        .to_ascii_lowercase()
}

fn starts_with(words: &[String], expected: &[&str]) -> bool {
    starts_with_at(words, 0, expected)
}

fn starts_with_at(words: &[String], index: usize, expected: &[&str]) -> bool {
    let Some(slice) = words.get(index..index.saturating_add(expected.len())) else {
        return false;
    };
    slice
        .iter()
        .zip(expected)
        .all(|(actual, expected)| actual.eq_ignore_ascii_case(expected))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn auto(input: &str) -> String {
        canonicalize_cli(input, CliFormattingMode::Auto, &CliLexicon::builtins())
    }

    #[test]
    fn issue_golden_examples_are_exact() {
        let fixtures = [
            ("npx cc usage at latest", "npx ccusage@latest"),
            ("NPM run Tauri dev", "npm run tauri dev"),
            (
                "npx create vite at latest my app dash dash template react typescript",
                "npx create-vite@latest my-app --template react-ts",
            ),
            (
                "git checkout dash b feature slash streaming",
                "git checkout -b feature/streaming",
            ),
            (
                "cargo test dash dash dash test threads equals one",
                "cargo test -- --test-threads=1",
            ),
        ];
        for (spoken, expected) in fixtures {
            assert_eq!(auto(spoken), expected, "fixture: {spoken}");
        }
    }

    #[test]
    fn spoken_dashes_inside_a_long_flag_join_it() {
        let fixtures = [
            (
                "npm install dash dash save dash dev typescript",
                "npm install --save-dev typescript",
            ),
            (
                "git push dash dash force dash with dash lease",
                "git push --force-with-lease",
            ),
            (
                "git commit dash dash no dash verify dash m",
                "git commit --no-verify -m",
            ),
            (
                "npm install dash save dash dev typescript",
                "npm install --save-dev typescript",
            ),
            // Short options and new long flags still start a new word.
            ("git commit dash dash amend dash m", "git commit --amend -m"),
            ("git push dash dash force", "git push --force"),
            (
                "docker run dash dash rm dash dash name web image",
                "docker run --rm --name web image",
            ),
            (
                "kubectl get pods dash n murmur",
                "kubectl get pods -n murmur",
            ),
            (
                "cargo test dash dash dash test threads equals one",
                "cargo test -- --test-threads=1",
            ),
            ("cargo run dash dash dash dash help", "cargo run -- --help"),
        ];
        for (spoken, expected) in fixtures {
            assert_eq!(auto(spoken), expected, "fixture: {spoken}");
        }
        // A two-letter segment is a short-option cluster, never a suffix.
        assert!(!auto("docker run dash dash rm dash it image").contains("--rm-"));
        for command in [
            "npm install --save-dev typescript",
            "docker run --rm -it image",
            "git commit --amend -m",
            "ls -la",
            "git push --force",
        ] {
            assert_eq!(auto(command), command, "fixture: {command}");
        }
    }

    #[test]
    fn ordinary_prose_is_byte_for_byte_unchanged() {
        let fixtures = [
            "I use git and cargo every day.",
            "Git is useful, but Docker is not a verb here.",
            "Git status is useful in scripts.",
            "cargo test and Docker builds are topics.",
            "docker run is a common phrase.",
            "npx makes scaffolding easier.",
            "cargo cults are a historical topic",
            "Please send it at noon — pipe is a noun.",
            "  npm is a package manager, not this sentence.  ",
            "A slash separates path components.",
            "A slash command is a command whose name starts with a slash.",
            "We discussed slash command syntax.",
            "Use a slash command in this app.",
            "Slash command support is useful.",
            "The slash command name is configurable.",
        ];
        for prose in fixtures {
            assert_eq!(
                auto(prose).as_bytes(),
                prose.as_bytes(),
                "fixture: {prose:?}"
            );
        }
    }

    #[test]
    fn inline_slash_command_references_preserve_surrounding_prose() {
        assert_eq!(
            auto(
                "I'm missing skills like slash command chat, slash command vault dash in, and slash command vault hyphen out."
            ),
            "I'm missing skills like /chat, /vault-in, and /vault-out."
        );
        assert_eq!(
            auto("Try “forward slash command review” before slash command ship!"),
            "Try “/review” before /ship!"
        );
        assert_eq!(
            auto("Use slash command named format or slash command called support."),
            "Use /format or /support."
        );
    }

    #[test]
    fn inline_slash_commands_use_bounded_context_aliases() {
        let lexicon = CliLexicon::from_context(Some("vault-in"), &[]);
        assert_eq!(
            canonicalize_cli(
                "Try slash command vault in, then continue.",
                CliFormattingMode::Auto,
                &lexicon,
            ),
            "Try /vault-in, then continue."
        );
    }

    #[test]
    fn inline_slash_command_output_is_idempotent_and_explicit_when_disabled() {
        let lexicon = CliLexicon::builtins();
        let formatted = canonicalize_cli(
            "Use slash command vault dash in.",
            CliFormattingMode::Disabled,
            &lexicon,
        );
        assert_eq!(formatted, "Use /vault-in.");
        assert_eq!(
            canonicalize_cli(&formatted, CliFormattingMode::Disabled, &lexicon),
            formatted
        );
        assert_eq!(
            canonicalize_cli(
                "Use slash command chat in this profile.",
                CliFormattingMode::Enabled,
                &lexicon,
            ),
            "Use /chat in this profile"
        );
        assert_eq!(auto("Try slash command “chat” now."), "Try “/chat” now.");
    }

    #[test]
    fn explicit_trigger_formats_unknown_tools() {
        assert_eq!(
            auto("command mytool dash dash config path slash file"),
            "mytool --config path/file"
        );
    }

    #[test]
    fn enabled_profile_supports_unknown_tools_without_rewriting_plain_text() {
        let lexicon = CliLexicon::builtins();
        assert_eq!(
            canonicalize_cli(
                "mytool dash dash unicode café",
                CliFormattingMode::Enabled,
                &lexicon,
            ),
            "mytool --unicode café"
        );
        assert_eq!(
            canonicalize_cli(
                "ordinary Unicode café 日本語",
                CliFormattingMode::Enabled,
                &lexicon
            ),
            "ordinary Unicode café 日本語"
        );
    }

    #[test]
    fn disabled_profile_still_allows_explicit_trigger_only() {
        let lexicon = CliLexicon::builtins();
        assert_eq!(
            canonicalize_cli(
                "git checkout dash b test",
                CliFormattingMode::Disabled,
                &lexicon
            ),
            "git checkout dash b test"
        );
        assert_eq!(
            canonicalize_cli(
                "command git checkout dash b test",
                CliFormattingMode::Disabled,
                &lexicon
            ),
            "git checkout -b test"
        );
    }

    #[test]
    fn canonical_output_is_idempotent() {
        let fixtures = [
            "npx ccusage@latest",
            "npm run tauri dev",
            "git checkout -b feature/streaming",
            "cargo test -- --test-threads=1",
            "docker run --name café image:latest",
        ];
        for command in fixtures {
            assert_eq!(auto(command), command, "fixture: {command}");
        }
    }

    #[test]
    fn activation_predicate_recognizes_canonical_commands_and_rejects_prose() {
        let lexicon = CliLexicon::builtins();
        assert!(is_cli_utterance(
            "git status",
            CliFormattingMode::Auto,
            &lexicon
        ));
        assert!(is_cli_utterance(
            "command unknown-tool dash dash help",
            CliFormattingMode::Disabled,
            &lexicon
        ));
        assert!(!is_cli_utterance(
            "Git status is useful in scripts.",
            CliFormattingMode::Auto,
            &lexicon
        ));
    }

    #[test]
    fn physical_lines_bound_command_spans_and_preserve_line_endings() {
        let input = "git status\r\nordinary Git prose.\ncargo test -- --test-threads=1";
        assert_eq!(auto(input).as_bytes(), input.as_bytes());

        assert_eq!(
            auto("git checkout dash b feature slash streaming\nordinary Git prose."),
            "git checkout -b feature/streaming\nordinary Git prose."
        );
    }

    #[test]
    fn punctuation_quotes_redirects_and_unicode_are_safe() {
        assert_eq!(
            auto("kubectl get pods pipe grep double quote café 日本語 double quote redirect to output dot txt"),
            "kubectl get pods | grep \"café 日本語\" > output.txt"
        );
    }

    #[test]
    fn context_terms_and_approved_atom_mappings_extend_the_lexicon() {
        let lexicon = CliLexicon::from_context(
            Some("deployPreview custom_script"),
            &[("my package".to_string(), "@scope/pkg".to_string())],
        );
        assert_eq!(
            canonicalize_cli(
                "command deploy preview dash dash task custom script",
                CliFormattingMode::Auto,
                &lexicon,
            ),
            "deployPreview --task custom_script"
        );
        assert_eq!(
            canonicalize_cli("command npx my package", CliFormattingMode::Auto, &lexicon),
            "npx @scope/pkg"
        );
    }
}
