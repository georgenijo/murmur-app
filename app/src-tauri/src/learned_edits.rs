//! Which words the user keeps fixing after a paste, and when to save a spelling.
//!
//! Pure text rules plus one small private file. `edit_watch` supplies the text a
//! field held after a paste; only short word-for-word swaps are ever stored. A
//! swap becomes a saved spelling after [`TEACH_AFTER`] corrections in a row.

use std::collections::HashMap;
use std::fs;
use std::io::BufRead;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use crate::correction::{levenshtein_bounded, phonetic_key};
use crate::MutexExt;

const FILE: &str = "learned-edits.json";
/// Corrections in a row before a spelling is saved.
const TEACH_AFTER: u32 = 3;
const MAX_PAIRS: usize = 200;
const FORGET_AFTER_MS: u64 = 90 * 24 * 60 * 60 * 1_000;
const MAX_WORDS: usize = 3;
const MAX_CHARS: usize = 48;
/// Characters kept from each side of the pasted text to find it again.
const CONTEXT_CHARS: usize = 40;
pub(crate) const WORD_LIST: &str = "/usr/share/dict/words";

static STORE: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(crate) struct Swap {
    pub(crate) heard: String,
    pub(crate) written: String,
}

/// Where the pasted text sits in its field: the text around it, never stored.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Place {
    before: String,
    after: String,
    offset: usize,
}

fn tail(text: &str, chars: usize) -> &str {
    let start = text.char_indices().rev().nth(chars.saturating_sub(1));
    &text[start.map_or(0, |(index, _)| index)..]
}

fn head(text: &str, chars: usize) -> &str {
    let end = text.char_indices().nth(chars);
    &text[..end.map_or(text.len(), |(index, _)| index)]
}

/// Find `pasted` in the field right after the paste. Delivery may have changed
/// the case of its first letter to continue a sentence.
pub(crate) fn locate(value: &str, pasted: &str) -> Option<(Place, String)> {
    let pasted = pasted.trim();
    let first = pasted.chars().next()?;
    let rest = &pasted[first.len_utf8()..];
    let start = value.rfind(pasted).or_else(|| {
        let swapped: String = if first.is_uppercase() {
            first.to_lowercase().collect()
        } else {
            first.to_uppercase().collect()
        };
        value.rfind(&format!("{swapped}{rest}"))
    })?;
    // Same byte length unless the case change altered it.
    let end = start + value[start..].find(rest)? + rest.len();
    let place = Place {
        before: tail(&value[..start], CONTEXT_CHARS).to_string(),
        after: head(&value[end..], CONTEXT_CHARS).to_string(),
        offset: start,
    };
    Some((place, value[start..end].to_string()))
}

/// The text now standing where the paste was, or `None` once it is gone (sent,
/// cleared, or its surroundings rewritten).
pub(crate) fn current<'a>(value: &'a str, place: &Place) -> Option<&'a str> {
    let start = if place.before.is_empty() {
        0
    } else {
        value
            .match_indices(&place.before)
            .map(|(index, found)| index + found.len())
            .min_by_key(|end| end.abs_diff(place.offset))?
    };
    let rest = &value[start..];
    let end = if place.after.trim().is_empty() {
        rest.len()
    } else {
        rest.find(&place.after)?
    };
    let text = &rest[..end];
    (!text.trim().is_empty()).then_some(text)
}

fn trim_word(word: &str) -> &str {
    word.trim_matches(|c: char| !c.is_alphanumeric())
}

fn same_word(left: &str, right: &str) -> bool {
    trim_word(left) == trim_word(right)
}

/// Word-for-word replacements between what was pasted and what stands there
/// now. Text typed before or after the paste is not a change to it. Returns
/// nothing for a rewrite: most pasted words must still be there.
pub(crate) fn swaps(pasted: &str, now: &str) -> Vec<Swap> {
    let old: Vec<&str> = pasted.split_whitespace().collect();
    let new: Vec<&str> = now.split_whitespace().collect();
    if old.is_empty() || old.len() > 400 || new.len() > 800 {
        return Vec::new();
    }
    let width = new.len() + 1;
    let mut lengths = vec![0_u16; (old.len() + 1) * width];
    for i in (0..old.len()).rev() {
        for j in (0..new.len()).rev() {
            lengths[i * width + j] = if same_word(old[i], new[j]) {
                lengths[(i + 1) * width + j + 1] + 1
            } else {
                lengths[(i + 1) * width + j].max(lengths[i * width + j + 1])
            };
        }
    }
    let kept = usize::from(lengths[0]);
    if kept * 2 < old.len() || kept == 0 {
        return Vec::new();
    }
    let mut found = Vec::new();
    let (mut i, mut j) = (0, 0);
    while i < old.len() || j < new.len() {
        if i < old.len() && j < new.len() && same_word(old[i], new[j]) {
            (i, j) = (i + 1, j + 1);
            continue;
        }
        let (from, to) = (i, j);
        while (i < old.len() || j < new.len())
            && !(i < old.len() && j < new.len() && same_word(old[i], new[j]))
        {
            if j >= new.len()
                || (i < old.len() && lengths[(i + 1) * width + j] >= lengths[i * width + j + 1])
            {
                i += 1;
            } else {
                j += 1;
            }
        }
        let (removed, added) = (&old[from..i], &new[to..j]);
        if (1..=MAX_WORDS).contains(&removed.len()) && (1..=MAX_WORDS).contains(&added.len()) {
            found.push(Swap {
                heard: trim_word(&removed.join(" ")).to_string(),
                written: trim_word(&added.join(" ")).to_string(),
            });
        }
    }
    found
}

fn words(text: &str) -> Vec<String> {
    text.split_whitespace()
        .map(|word| trim_word(word).to_lowercase())
        .filter(|word| !word.is_empty())
        .collect()
}

fn says(text: &str, phrase: &str) -> bool {
    let (text, phrase) = (words(text), words(phrase));
    !phrase.is_empty() && text.windows(phrase.len()).any(|window| window == phrase)
}

/// The forms of a word the dictionary may list it under.
pub(crate) fn stems(word: &str) -> Vec<String> {
    let mut stems = vec![word.to_string()];
    for (ending, replacement) in [
        ("'s", ""),
        ("ies", "y"),
        ("es", ""),
        ("s", ""),
        ("ied", "y"),
        ("ed", ""),
        ("d", ""),
        ("ing", ""),
        ("ing", "e"),
        ("er", ""),
        ("ly", ""),
    ] {
        if let Some(stem) = word.strip_suffix(ending) {
            if stem.len() > 1 {
                stems.push(format!("{stem}{replacement}"));
                let mut doubled = stem.chars().rev();
                if doubled.next() == doubled.next() {
                    stems.push(stem[..stem.len() - 1].to_string());
                }
            }
        }
    }
    stems
}

/// Which of `candidates` (lowercase) are ordinary English words. Without the
/// system word list every word counts as ordinary, so nothing is learned.
pub(crate) fn ordinary(candidates: &[String], list: &Path) -> Vec<bool> {
    let mut by_stem: HashMap<String, Vec<usize>> = HashMap::new();
    for (index, word) in candidates.iter().enumerate() {
        for stem in stems(word) {
            by_stem.entry(stem).or_default().push(index);
        }
    }
    // "I", "a" and the letters of a spelled-out word, also in "I'm".
    let letter = |word: &String| word.split(['\'', '\u{2019}']).next().map(str::len) == Some(1);
    let mut found: Vec<bool> = candidates.iter().map(letter).collect();
    let Ok(file) = fs::File::open(list) else {
        return vec![true; candidates.len()];
    };
    for line in std::io::BufReader::new(file).lines() {
        let Ok(line) = line else {
            return vec![true; candidates.len()];
        };
        // Capitalized entries are names, which are what we want to learn.
        for &index in by_stem.get(&line).into_iter().flatten() {
            found[index] = true;
        }
    }
    found
}

/// Whether the swap fixes how a name or term was heard, rather than rewording.
fn worth_learning(swap: &Swap, raw: &str, pasted: &str, list: &Path) -> bool {
    let Swap { heard, written } = swap;
    let lower = |text: &str| words(text).join(" ");
    let (heard_key, written_key) = (lower(heard), lower(written));
    if heard_key.is_empty()
        || written_key.is_empty()
        // A saved spelling ignores case, so it could not apply this one.
        || heard_key == written_key
        || heard.contains(',')
        || written.contains(',')
        || heard.chars().count() > MAX_CHARS
        || written.chars().count() > MAX_CHARS
        || !heard.chars().any(char::is_alphabetic)
        || !written.chars().any(char::is_alphabetic)
        // The rule must match what the engine writes, not a later correction.
        || !says(raw, heard)
    {
        return false;
    }
    let letters = |text: &str| -> String { text.chars().filter(|c| c.is_alphanumeric()).collect() };
    let (heard_letters, written_letters) = (letters(&heard_key), letters(&written_key));
    let limit = heard_letters
        .chars()
        .count()
        .max(written_letters.chars().count())
        / 2;
    if levenshtein_bounded(&heard_letters, &written_letters, limit) > limit
        && phonetic_key(&heard_letters) != phonetic_key(&written_letters)
    {
        return false;
    }
    let heard_words = words(heard);
    let written_words = words(written);
    let all: Vec<String> = heard_words.iter().chain(&written_words).cloned().collect();
    let ordinary = ordinary(&all, list);
    let (heard_ordinary, written_ordinary) = ordinary.split_at(heard_words.len());
    // One ordinary word would be replaced everywhere it is meant.
    if heard_words.len() == 1 && heard_ordinary[0] {
        return false;
    }
    // A capital inside a sentence marks a name; at its start it says nothing.
    let starts_sentence = pasted.trim_start().starts_with(heard.as_str())
        || [". ", "? ", "! ", "\n"]
            .iter()
            .any(|end| pasted.contains(&format!("{end}{heard}")));
    let shaped = written.chars().any(|c| c.is_numeric())
        || written.split_whitespace().any(|word| {
            // "I" and "I'm" are capitals, not names.
            if matches!(word.split(['\'', '\u{2019}']).next(), Some("I")) {
                return false;
            }
            let inner = word.chars().skip(1).any(char::is_uppercase);
            inner || (!starts_sentence && word.starts_with(char::is_uppercase))
        });
    // Ordinary words fixed to something without a name's shape are a matter of
    // style ("could not" to "couldn't"), not a mishearing.
    let all_ordinary = |flags: &[bool]| flags.iter().all(|ordinary| *ordinary);
    shaped || !(all_ordinary(heard_ordinary) || all_ordinary(written_ordinary))
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Pair {
    heard: String,
    written: String,
    count: u32,
    last_seen_ms: u64,
    /// Handed to settings once. Kept, so a spelling the user deletes stays gone.
    taught: bool,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Pairs {
    version: u32,
    pairs: Vec<Pair>,
}

pub(crate) fn path(app_data: &Path) -> PathBuf {
    app_data.join(FILE)
}

fn load(path: &Path) -> Pairs {
    fs::read(path)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

fn save(path: &Path, pairs: &Pairs) -> Result<(), String> {
    use std::io::Write;
    let failed = |error: std::io::Error| format!("learned edits error: {:?}", error.kind());
    let partial = path.with_extension("partial");
    let mut options = fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let json = serde_json::to_vec(pairs).map_err(|_| "learned edits error: encode".to_string())?;
    options
        .open(&partial)
        .and_then(|mut file| file.write_all(&json))
        .and_then(|()| fs::rename(&partial, path))
        .map_err(failed)
}

/// Count what the user did with one pasted dictation. Returns whether a
/// spelling is now ready to be saved. `wanted` runs under the store lock, so
/// nothing is written once the setting is off.
pub(crate) fn record(
    path: &Path,
    raw: &str,
    pasted: &str,
    now_text: &str,
    now_ms: u64,
    wanted: impl FnOnce() -> bool,
) -> Result<bool, String> {
    record_with(
        path,
        raw,
        pasted,
        now_text,
        now_ms,
        wanted,
        Path::new(WORD_LIST),
    )
}

fn record_with(
    path: &Path,
    raw: &str,
    pasted: &str,
    now_text: &str,
    now_ms: u64,
    wanted: impl FnOnce() -> bool,
    list: &Path,
) -> Result<bool, String> {
    let fixed: Vec<Swap> = swaps(pasted, now_text)
        .into_iter()
        .filter(|swap| worth_learning(swap, raw, pasted, list))
        .collect();
    let _store = STORE.lock_or_recover();
    if !wanted() {
        return Ok(false);
    }
    let mut stored = load(path);
    let same = |a: &str, b: &str| words(a) == words(b);
    let mut changed = false;
    // Left as it was: the word is sometimes right, so start counting again.
    for pair in stored.pairs.iter_mut().filter(|pair| !pair.taught) {
        if pair.count > 0 && says(pasted, &pair.heard) && says(now_text, &pair.heard) {
            pair.count = 0;
            changed = true;
        }
    }
    for swap in fixed {
        changed = true;
        // Two different fixes for one word cancel each other out.
        for pair in stored.pairs.iter_mut() {
            if same(&pair.heard, &swap.heard) && pair.written != swap.written {
                pair.count = 0;
            }
        }
        let known = stored
            .pairs
            .iter_mut()
            .find(|pair| same(&pair.heard, &swap.heard) && pair.written == swap.written);
        match known {
            Some(pair) => {
                pair.count = pair.count.saturating_add(1);
                pair.last_seen_ms = now_ms;
            }
            None => stored.pairs.push(Pair {
                heard: swap.heard,
                written: swap.written,
                count: 1,
                last_seen_ms: now_ms,
                taught: false,
            }),
        }
    }
    if !changed {
        return Ok(false);
    }
    stored.version = 1;
    stored.pairs.retain(|pair| {
        pair.taught
            || (pair.count > 0 && now_ms.saturating_sub(pair.last_seen_ms) < FORGET_AFTER_MS)
    });
    stored
        .pairs
        .sort_by_key(|pair| std::cmp::Reverse(pair.last_seen_ms));
    stored.pairs.truncate(MAX_PAIRS);
    save(path, &stored)?;
    Ok(stored.pairs.iter().any(ready))
}

fn ready(pair: &Pair) -> bool {
    !pair.taught && pair.count >= TEACH_AFTER
}

/// Hand over the spellings that are ready, each one once.
pub(crate) fn take_ready(path: &Path) -> Result<Vec<Swap>, String> {
    let _store = STORE.lock_or_recover();
    let mut stored = load(path);
    let mut taken = Vec::new();
    for pair in stored.pairs.iter_mut().filter(|pair| ready(pair)) {
        pair.taught = true;
        taken.push(Swap {
            heard: pair.heard.clone(),
            written: pair.written.clone(),
        });
    }
    if !taken.is_empty() {
        save(path, &stored)?;
    }
    Ok(taken)
}

/// Turning the setting off deletes everything counted so far.
pub(crate) fn forget(path: &Path) {
    let _store = STORE.lock_or_recover();
    let _ = fs::remove_file(path);
}

#[cfg(test)]
#[path = "learned_edits_tests.rs"]
mod tests;
