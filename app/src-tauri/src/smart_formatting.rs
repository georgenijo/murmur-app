//! Deterministic prose formatting and bounded same-utterance backtracking.
//!
//! Rules in this module require explicit spoken structure. Ambiguous prose is
//! returned unchanged, and no rule reads external context or performs I/O.

use aho_corasick::AhoCorasick;
use std::borrow::Cow;
use std::sync::OnceLock;

const MAX_BACKTRACK_REPLACEMENT_WORDS: usize = 4;
const MAX_BACKTRACK_REPLACEMENT_CHARS: usize = 64;
const MAX_LIST_ITEMS: usize = 10;
const MAX_LIST_ITEM_WORDS: usize = 24;
#[cfg(test)]
const MAX_PAIRED_CONTENT_CHARS: usize = 240;
const MAX_SMART_FORMATTING_INPUT_BYTES: usize = 16 * 1024;

#[derive(Debug, Clone)]
struct WordSpan {
    start: usize,
    end: usize,
    lower: String,
}

/// Apply the complete deterministic prose-formatting grammar.
pub(crate) fn format_smart_prose(input: &str) -> String {
    if input.trim().is_empty() || input.len() > MAX_SMART_FORMATTING_INPUT_BYTES {
        return input.to_string();
    }

    let s1 = apply_bounded_backtrack(input);
    let s2 = match format_explicit_email(&s1) {
        Cow::Borrowed(_) => s1,
        Cow::Owned(v) => Cow::Owned(v),
    };
    let s3 = match format_explicit_url(&s2) {
        Cow::Borrowed(_) => s2,
        Cow::Owned(v) => Cow::Owned(v),
    };
    match format_spoken_enumeration(&s3) {
        Cow::Borrowed(_) => s3.into_owned(),
        Cow::Owned(v) => v,
    }
}

fn apply_bounded_backtrack(input: &str) -> Cow<'_, str> {
    const MARKERS: &[(&str, bool)] = &[
        ("actually, make that", false),
        // Without the spoken comma, require a separator before the cue. This
        // keeps ordinary prose such as "I can actually make that change" from
        // being mistaken for a correction.
        ("actually make that", true),
        // "no wait" is ordinary prose ("there was no wait, make that call"),
        // so every spelling of this cue needs a separator before it.
        ("no wait, make that", true),
        ("no, wait, make that", true),
        ("no wait make that", true),
        ("i mean", true),
        ("or rather", true),
        ("rather", true),
    ];

    static BACKTRACK_AC: OnceLock<AhoCorasick> = OnceLock::new();
    let ac = BACKTRACK_AC.get_or_init(|| {
        AhoCorasick::builder()
            .ascii_case_insensitive(true)
            .build(MARKERS.iter().map(|(m, _)| *m))
            .expect("backtrack marker automaton builds")
    });
    if ac.find(input).is_none() {
        return Cow::Borrowed(input);
    }

    let lower = input.to_ascii_lowercase();
    let mut selected: Option<(usize, usize, bool)> = None;
    for (marker, requires_punctuation) in MARKERS {
        for (start, _) in lower.match_indices(marker) {
            if !is_phrase_boundary(&lower, start, marker.len()) {
                continue;
            }
            if *requires_punctuation && !has_correction_separator(input, start) {
                continue;
            }
            let end = start + marker.len();
            if selected.is_none_or(|(selected_start, _, _)| start > selected_start) {
                selected = Some((start, end, *requires_punctuation));
            }
        }
    }

    let Some((marker_start, marker_end, _)) = selected else {
        return Cow::Borrowed(input);
    };
    let replacement_raw = input[marker_end..]
        .trim_start_matches(|ch: char| ch.is_whitespace() || matches!(ch, ',' | ':' | '-' | '—'))
        .trim();
    let replacement = replacement_raw.trim_end_matches(['.', ',', ';', '!', '?']);
    let replacement_words = replacement.split_whitespace().count();
    if replacement.is_empty()
        || replacement.len() > MAX_BACKTRACK_REPLACEMENT_CHARS
        || !(1..=MAX_BACKTRACK_REPLACEMENT_WORDS).contains(&replacement_words)
        || replacement.contains(['\n', '\r'])
        || replacement.to_ascii_lowercase().starts_with("is ")
        || replacement.to_ascii_lowercase().starts_with("that ")
        || replacement.to_ascii_lowercase().starts_with("than ")
    {
        return Cow::Borrowed(input);
    }

    let mut prefix = input[..marker_start].trim_end().to_string();
    trim_correction_separator(&mut prefix);
    let Some((mut word_start, word_end)) = last_word_range(&prefix) else {
        return Cow::Borrowed(input);
    };
    let abandoned = &prefix[word_start..word_end];

    // A restatement that repeats the final term ("four people, make that six
    // people") abandons as many trailing words as it restates. Replacing
    // only the final term would keep the abandoned modifier ("four six
    // people"), so widen the abandoned span to the replacement's length.
    // Fail closed if the prefix is too short or the span would cross
    // punctuation such as a sentence boundary.
    let replacement_last = replacement.split_whitespace().last().unwrap_or_default();
    if replacement_words > 1 && abandoned.eq_ignore_ascii_case(replacement_last) {
        for _ in 1..replacement_words {
            let Some((previous_start, previous_end)) = last_word_range(&prefix[..word_start])
            else {
                return Cow::Borrowed(input);
            };
            if !prefix[previous_end..word_start].trim().is_empty() {
                return Cow::Borrowed(input);
            }
            word_start = previous_start;
        }
        if prefix[word_start..word_end].eq_ignore_ascii_case(replacement) {
            return Cow::Borrowed(input);
        }
        prefix.replace_range(word_start..word_end, replacement);
        return Cow::Owned(finish_backtrack_sentence(prefix));
    }
    if abandoned.eq_ignore_ascii_case(replacement) {
        return Cow::Borrowed(input);
    }

    // This intentionally replaces only the final abandoned term. If a
    // multi-word replacement begins with the preceding term, applying it would
    // duplicate that term ("next Friday" -> "next next Monday"). Fail closed
    // instead of guessing at a wider abandoned phrase.
    if replacement_words > 1 {
        let before_abandoned = prefix[..word_start].trim_end();
        if let Some((previous_start, previous_end)) = last_word_range(before_abandoned) {
            let previous = &before_abandoned[previous_start..previous_end];
            let replacement_first = replacement.split_whitespace().next().unwrap_or_default();
            if previous.eq_ignore_ascii_case(replacement_first) {
                return Cow::Borrowed(input);
            }
        }
    }

    prefix.replace_range(word_start..word_end, replacement);
    Cow::Owned(finish_backtrack_sentence(prefix))
}

fn finish_backtrack_sentence(mut prefix: String) -> String {
    while prefix.ends_with(|ch: char| ch.is_whitespace()) {
        prefix.pop();
    }
    if !prefix.ends_with(['.', '!', '?']) {
        prefix.push('.');
    }
    prefix
}

fn has_correction_separator(input: &str, marker_start: usize) -> bool {
    let prefix = input[..marker_start].trim_end();
    prefix.ends_with([',', ';', '—'])
        || prefix.ends_with(" -")
        || prefix.to_ascii_lowercase().ends_with("em dash")
}

fn trim_correction_separator(prefix: &mut String) {
    while prefix.ends_with(|ch: char| ch.is_whitespace()) {
        prefix.pop();
    }
    let lower = prefix.to_ascii_lowercase();
    if lower.ends_with("em dash") {
        prefix.truncate(prefix.len() - "em dash".len());
    }
    while prefix.ends_with(|ch: char| ch.is_whitespace() || matches!(ch, ',' | ';' | '-' | '—')) {
        prefix.pop();
    }
}

fn last_word_range(input: &str) -> Option<(usize, usize)> {
    let end = input
        .char_indices()
        .rev()
        .find(|(_, ch)| ch.is_alphanumeric())
        .map(|(index, ch)| index + ch.len_utf8())?;
    let start = input[..end]
        .char_indices()
        .rev()
        .find(|(_, ch)| !ch.is_alphanumeric() && !matches!(ch, '\'' | '-'))
        .map_or(0, |(index, ch)| index + ch.len_utf8());
    Some((start, end))
}

fn format_spoken_enumeration(input: &str) -> Cow<'_, str> {
    static FIRST_AC: OnceLock<AhoCorasick> = OnceLock::new();
    let ac = FIRST_AC.get_or_init(|| {
        AhoCorasick::builder()
            .ascii_case_insensitive(true)
            .build(["first"])
            .expect("first trigger automaton builds")
    });
    if ac.find(input).is_none() {
        return Cow::Borrowed(input);
    }

    const ORDINALS: &[&str] = &[
        "first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth",
        "tenth",
    ];

    let words = word_spans(input);
    let Some(first_index) = words.iter().position(|word| word.lower == "first") else {
        return Cow::Borrowed(input);
    };
    let prefix = input[..words[first_index].start].trim();
    if !valid_list_prefix(prefix) {
        return Cow::Borrowed(input);
    }

    let mut markers = vec![(1usize, first_index)];
    let mut expected_rank = 2usize;
    for (index, word) in words.iter().enumerate().skip(first_index + 1) {
        let Some(rank) = ORDINALS
            .iter()
            .position(|ordinal| *ordinal == word.lower)
            .map(|rank| rank + 1)
        else {
            continue;
        };
        if rank != expected_rank || rank > MAX_LIST_ITEMS {
            return Cow::Borrowed(input);
        }
        markers.push((rank, index));
        expected_rank += 1;
    }
    if markers.len() < 2 {
        return Cow::Borrowed(input);
    }

    let mut items = Vec::with_capacity(markers.len());
    for (position, (_, word_index)) in markers.iter().enumerate() {
        let start = words[*word_index].end;
        let end = markers
            .get(position + 1)
            .map_or(input.len(), |(_, next_index)| words[*next_index].start);
        let item = trim_list_item(&input[start..end]);
        let word_count = item.split_whitespace().count();
        if item.is_empty() || !(1..=MAX_LIST_ITEM_WORDS).contains(&word_count) {
            return Cow::Borrowed(input);
        }
        items.push(capitalize_first(item));
    }

    let mut output = String::new();
    if !prefix.is_empty() {
        output.push_str(prefix.trim_end_matches([':', ',', ';']));
        output.push(':');
        output.push('\n');
    }
    for (index, item) in items.iter().enumerate() {
        if index > 0 {
            output.push('\n');
        }
        output.push_str(&(index + 1).to_string());
        output.push_str(". ");
        output.push_str(item);
    }
    Cow::Owned(output)
}

fn valid_list_prefix(prefix: &str) -> bool {
    if prefix.is_empty() {
        return true;
    }
    let normalized = prefix
        .trim_end_matches([':', ',', ';'])
        .to_ascii_lowercase();
    normalized.ends_with(" are")
        || normalized.ends_with(" include")
        || normalized.ends_with(" includes")
        || normalized.ends_with(" follows")
        || normalized.ends_with(" following")
        || normalized.ends_with(" priorities")
        || normalized.ends_with(" tasks")
        || normalized.ends_with(" steps")
        || normalized.ends_with(" reasons")
        || normalized.ends_with(" items")
        || normalized.ends_with(" goals")
}

fn trim_list_item(item: &str) -> &str {
    item.trim_matches(|ch: char| {
        ch.is_whitespace() || matches!(ch, ',' | ';' | ':' | '.' | '!' | '?' | '-' | '—')
    })
}

fn capitalize_first(input: &str) -> String {
    let mut output = String::with_capacity(input.len());
    let mut capitalized = false;
    for ch in input.chars() {
        if !capitalized && ch.is_alphabetic() {
            output.extend(ch.to_uppercase());
            capitalized = true;
        } else {
            output.push(ch);
        }
    }
    output
}

fn format_explicit_email(input: &str) -> Cow<'_, str> {
    static EMAIL_AC: OnceLock<AhoCorasick> = OnceLock::new();
    let ac = EMAIL_AC.get_or_init(|| {
        AhoCorasick::builder()
            .ascii_case_insensitive(true)
            .build(["email"])
            .expect("email trigger automaton builds")
    });
    if ac.find(input).is_none() {
        return Cow::Borrowed(input);
    }
    let words = word_spans(input);
    let cue_indices = words
        .iter()
        .enumerate()
        .filter(|(_, word)| word.lower == "email")
        .map(|(index, _)| index)
        .collect::<Vec<_>>();
    if cue_indices.is_empty() {
        return Cow::Borrowed(input);
    }

    for at_index in (1..words.len()).rev() {
        if words[at_index].lower != "at" || at_index + 3 >= words.len() {
            continue;
        }
        let mut local_start = at_index - 1;
        while local_start >= 2
            && matches!(
                words[local_start - 1].lower.as_str(),
                "dot" | "underscore" | "dash" | "hyphen" | "plus"
            )
        {
            local_start -= 2;
        }
        let domain = &words[at_index + 1..];
        let Some(last_domain_offset) = domain.iter().rposition(|word| word.lower == "dot") else {
            continue;
        };
        if last_domain_offset == 0 || last_domain_offset + 1 >= domain.len() {
            continue;
        }
        let end_index = at_index + 1 + last_domain_offset + 1;
        if end_index - local_start + 1 > 12 {
            continue;
        }
        let Some(cue_index) = cue_indices
            .iter()
            .copied()
            .rev()
            .find(|cue| *cue < local_start)
        else {
            continue;
        };
        if local_start - cue_index > 8
            || input[words[cue_index].end..words[local_start].start]
                .contains(['.', '!', '?', '\n', '\r'])
        {
            continue;
        }
        let Some(address) =
            build_email_address(&words[local_start..=end_index], at_index - local_start)
        else {
            continue;
        };
        let mut output = String::with_capacity(input.len());
        output.push_str(&input[..words[local_start].start]);
        output.push_str(&address);
        output.push_str(&input[words[end_index].end..]);
        return Cow::Owned(output);
    }
    Cow::Borrowed(input)
}

fn build_email_address(words: &[WordSpan], at_index: usize) -> Option<String> {
    if at_index == 0 || at_index + 3 > words.len() || words[at_index].lower != "at" {
        return None;
    }
    let mut output = String::new();
    for word in &words[..at_index] {
        if !append_address_token(&mut output, &word.lower, true) {
            return None;
        }
    }
    if output.is_empty() {
        return None;
    }
    output.push('@');
    let domain_start = output.len();
    let mut dots = 0usize;
    for word in &words[at_index + 1..] {
        if word.lower == "dot" {
            if output.len() == domain_start || output.ends_with('.') {
                return None;
            }
            output.push('.');
            dots += 1;
        } else if !append_address_token(&mut output, &word.lower, false) {
            return None;
        }
    }
    (dots > 0 && !output.ends_with('.')).then_some(output)
}

fn append_address_token(output: &mut String, token: &str, local: bool) -> bool {
    let separator = match token {
        "dot" if local => Some('.'),
        "underscore" if local => Some('_'),
        "dash" | "hyphen" => Some('-'),
        "plus" if local => Some('+'),
        _ => None,
    };
    if let Some(separator) = separator {
        if output.is_empty() || output.ends_with(['.', '_', '-', '+', '@']) {
            return false;
        }
        output.push(separator);
        return true;
    }
    if token.is_empty() || !token.chars().all(|ch| ch.is_ascii_alphanumeric()) {
        return false;
    }
    output.push_str(token);
    true
}

fn format_explicit_url(input: &str) -> Cow<'_, str> {
    let trimmed = input.trim();
    let body = if trimmed.len() >= 4
        && trimmed.is_char_boundary(4)
        && trimmed[..4].eq_ignore_ascii_case("url ")
    {
        &trimmed[4..]
    } else if trimmed.len() >= 12
        && trimmed.is_char_boundary(12)
        && trimmed[..12].eq_ignore_ascii_case("web address ")
    {
        &trimmed[12..]
    } else {
        return Cow::Borrowed(input);
    };
    let body = body.trim_end_matches(['.', ',', ';', '!', '?']);
    let words = body
        .split_whitespace()
        .map(|word| word.to_ascii_lowercase())
        .collect::<Vec<_>>();
    if words.len() < 3 || words.len() > 20 || !words.iter().any(|word| word == "dot") {
        return Cow::Borrowed(input);
    }
    let Some(last_dot) = words.iter().rposition(|word| word == "dot") else {
        return Cow::Borrowed(input);
    };
    if last_dot + 1 >= words.len()
        || !words[last_dot + 1]
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric())
        || words
            .get(last_dot + 2)
            .is_some_and(|token| !matches!(token.as_str(), "slash" | "colon"))
    {
        return Cow::Borrowed(input);
    }

    let mut output = String::new();
    let mut index = 0;
    if starts_with_words(&words, 0, &["https", "colon", "slash", "slash"]) {
        output.push_str("https://");
        index = 4;
    } else if starts_with_words(&words, 0, &["http", "colon", "slash", "slash"]) {
        output.push_str("http://");
        index = 4;
    }
    let mut dots = 0usize;
    while index < words.len() {
        match words[index].as_str() {
            "dot" if !output.is_empty() && !output.ends_with(['.', '/', ':', '-']) => {
                output.push('.');
                dots += 1;
            }
            "slash" if !output.is_empty() && !output.ends_with('/') => output.push('/'),
            "colon" if !output.is_empty() && !output.ends_with(':') => output.push(':'),
            "dash" | "hyphen" if !output.is_empty() && !output.ends_with('-') => output.push('-'),
            token if token.chars().all(|ch| ch.is_ascii_alphanumeric()) => output.push_str(token),
            _ => return Cow::Borrowed(input),
        }
        index += 1;
    }
    if dots == 0 || output.ends_with(['.', '/', ':', '-']) {
        return Cow::Borrowed(input);
    }
    Cow::Owned(output)
}

fn word_spans(input: &str) -> Vec<WordSpan> {
    let mut words = Vec::new();
    let mut start: Option<usize> = None;
    for (index, ch) in input.char_indices() {
        if ch.is_alphanumeric() || matches!(ch, '\'' | '_') {
            start.get_or_insert(index);
        } else if let Some(word_start) = start.take() {
            words.push(WordSpan {
                start: word_start,
                end: index,
                lower: input[word_start..index].to_lowercase(),
            });
        }
    }
    if let Some(word_start) = start {
        words.push(WordSpan {
            start: word_start,
            end: input.len(),
            lower: input[word_start..].to_lowercase(),
        });
    }
    words
}

fn is_phrase_boundary(haystack: &str, start: usize, length: usize) -> bool {
    let before = haystack[..start].chars().next_back();
    let after = haystack[start + length..].chars().next();
    before.is_none_or(|ch| !ch.is_alphanumeric()) && after.is_none_or(|ch| !ch.is_alphanumeric())
}

fn starts_with_words(words: &[String], start: usize, phrase: &[&str]) -> bool {
    start + phrase.len() <= words.len()
        && words[start..start + phrase.len()]
            .iter()
            .zip(phrase)
            .all(|(actual, expected)| actual == expected)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn format_with_structure(input: &str) -> String {
        let prose = format_smart_prose(input);
        crate::spoken_structure::apply_spoken_structure(
            &prose,
            crate::spoken_structure::SpokenStructurePolicy::Extended,
        )
    }

    #[test]
    fn formats_clear_spoken_enumeration() {
        assert_eq!(
            format_smart_prose(
                "The three priorities are first reliability, second latency, third accuracy"
            ),
            "The three priorities are:\n1. Reliability\n2. Latency\n3. Accuracy"
        );
        assert_eq!(
            format_smart_prose("first red second green"),
            "1. Red\n2. Green"
        );
    }

    #[test]
    fn enumeration_requires_clear_consecutive_markers_and_bounded_items() {
        for prose in [
            "I first met George on second avenue",
            "The priorities are first reliability third accuracy",
            "The first release was better than the second",
            "The tasks are first second latency",
        ] {
            assert_eq!(format_smart_prose(prose), prose);
        }
        let long_item = format!("The tasks are first {} second done", "word ".repeat(25));
        assert_eq!(format_smart_prose(&long_item), long_item);
    }

    #[test]
    fn bounded_backtrack_replaces_only_the_abandoned_term() {
        assert_eq!(
            format_smart_prose("Ship it Friday—actually, make that Monday"),
            "Ship it Monday."
        );
        assert_eq!(
            format_smart_prose("Meet Friday, I mean Monday"),
            "Meet Monday."
        );
        assert_eq!(
            format_smart_prose("Keep the intro. Send it Friday, or rather Monday"),
            "Keep the intro. Send it Monday."
        );
    }

    #[test]
    fn no_wait_make_that_restates_the_abandoned_phrase() {
        // The documented cue, exactly as the speech model transcribed it.
        assert_eq!(
            format_smart_prose("Book a table for four people, no wait, make that six people."),
            "Book a table for six people."
        );
        assert_eq!(
            format_smart_prose("Book a table for four people, no, wait, make that six people."),
            "Book a table for six people."
        );
        assert_eq!(
            format_smart_prose("Ship it Friday, no wait make that Monday"),
            "Ship it Monday."
        );
        assert_eq!(
            format_smart_prose("Book a table for four people, I mean six people"),
            "Book a table for six people."
        );
        // The repeated final term widens only within one sentence.
        for prose in [
            "There was no wait, make that call now",
            "Done. People, no wait, make that six people.",
            "People, no wait, make that six people.",
            "Book four people, no wait, make that four people.",
        ] {
            assert_eq!(format_smart_prose(prose), prose);
        }
    }

    #[test]
    fn backtrack_rejects_discourse_and_unbounded_replacements() {
        for prose in [
            "What I mean is that the result is stable",
            "Actually this is already correct",
            "Ship it Friday, I mean that the whole previous paragraph should be rewritten now",
            "I would rather stay home",
            "I can actually make that change today",
            "Meet Friday, rather than Monday",
            "Send it next Friday—actually, make that next Monday",
        ] {
            assert_eq!(format_smart_prose(prose), prose);
        }
    }

    #[test]
    fn formatting_has_an_explicit_whole_utterance_resource_bound() {
        let over_limit = format!(
            "Email address {} at example dot com",
            "a".repeat(MAX_SMART_FORMATTING_INPUT_BYTES)
        );
        assert_eq!(format_smart_prose(&over_limit), over_limit);
    }

    #[test]
    fn formats_email_only_with_explicit_email_context() {
        assert_eq!(
            format_smart_prose("Email George at george at example dot com"),
            "Email George at george@example.com"
        );
        assert_eq!(
            format_smart_prose("Email address jane dot doe plus work at example dot org"),
            "Email address jane.doe+work@example.org"
        );
        let prose = "George is at example dot com today";
        assert_eq!(format_smart_prose(prose), prose);
    }

    #[test]
    fn formats_url_only_with_leading_bounded_cue() {
        assert_eq!(
            format_smart_prose("URL https colon slash slash example dot com slash docs"),
            "https://example.com/docs"
        );
        assert_eq!(
            format_smart_prose("web address www dot example dot org"),
            "www.example.org"
        );
        let prose = "Visit example dot com when ready";
        assert_eq!(format_smart_prose(prose), prose);
        let trailing_prose = "URL example dot com please";
        assert_eq!(format_smart_prose(trailing_prose), trailing_prose);
    }

    #[test]
    fn email_url_and_pair_grammars_fail_closed_at_their_bounds() {
        let long_url = format!("URL example dot com slash {}", "segment ".repeat(20));
        assert_eq!(format_smart_prose(&long_url), long_url);

        let long_pair = format!(
            "Say open quote {} close quote",
            "content ".repeat(MAX_PAIRED_CONTENT_CHARS)
        );
        assert_eq!(format_with_structure(&long_pair), long_pair);

        let long_email =
            "Email address one dot two dot three dot four dot five dot six at example dot com";
        assert_eq!(format_smart_prose(long_email), long_email);
    }

    #[test]
    fn explicit_punctuation_quotes_parentheses_and_paragraphs_are_deterministic() {
        assert_eq!(
            format_with_structure(
                "Say open quote ship it close quote period new paragraph Thanks exclamation mark"
            ),
            "Say \"ship it\".\n\nThanks!"
        );
        assert_eq!(
            format_with_structure("Use open paren optional close paren em dash carefully"),
            "Use (optional) — carefully"
        );
        assert_eq!(
            format_with_structure("Set x plus sign y equals sign ten percent sign"),
            "Set x + y = ten %"
        );
        assert_eq!(
            format_with_structure("slash step one question mark"),
            "/step one?"
        );
        assert_eq!(
            format_with_structure("root forward slash users backslash george"),
            "root/users\\george"
        );
        assert_eq!(
            format_with_structure("Use slash command chat"),
            "Use slash command chat"
        );
        assert_eq!(format_with_structure("one period two"), "one. two");
        let unpaired = "Say open quote this stays literal";
        assert_eq!(format_with_structure(unpaired), unpaired);
    }

    #[test]
    fn spoken_punctuation_absorbs_adjacent_model_auto_punctuation() {
        assert_eq!(
            format_with_structure("I have one idea. period"),
            "I have one idea."
        );
        assert_eq!(
            format_with_structure("Are we ready? question mark"),
            "Are we ready?"
        );
        assert_eq!(
            format_with_structure("Are we ready. question mark."),
            "Are we ready?"
        );
        assert_eq!(
            format_with_structure("slash step one question mark."),
            "/step one?"
        );
        assert_eq!(
            format_with_structure("Count one comma, two comma, three period."),
            "Count one, two, three."
        );
        assert_eq!(
            format_with_structure("Really question mark exclamation mark"),
            "Really?!"
        );
    }

    #[test]
    fn ambiguous_prose_without_complete_explicit_grammar_is_unchanged() {
        for prose in [
            "My email address changed yesterday",
            "The URL was documented in the ticket",
            "She said open quote but never closed it",
            "The first release was second to none",
            "I would rather stay home",
        ] {
            assert_eq!(format_smart_prose(prose), prose);
        }
    }

    #[test]
    fn formatting_is_idempotent_for_all_golden_outputs() {
        let fixtures = [
            "The three priorities are first reliability, second latency, third accuracy",
            "Ship it Friday—actually, make that Monday",
            "Email George at george at example dot com",
            "URL https colon slash slash example dot com slash docs",
            "Say open quote ship it close quote period",
        ];
        for fixture in fixtures {
            let once = format_with_structure(fixture);
            assert_eq!(format_with_structure(&once), once, "fixture: {fixture}");
        }
    }

    #[test]
    fn unicode_and_existing_formatted_text_are_preserved() {
        let prose = "Café déjà vu — 東京";
        assert_eq!(format_smart_prose(prose), prose);
        let spaced = "  Preserve exact whitespace when no grammar activates  ";
        assert_eq!(format_smart_prose(spaced), spaced);
        let list = "Priorities:\n1. Reliability\n2. Latency";
        assert_eq!(format_smart_prose(list), list);
    }
}
