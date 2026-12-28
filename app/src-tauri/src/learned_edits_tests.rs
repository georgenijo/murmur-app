use super::*;

fn list(dir: &Path) -> PathBuf {
    let path = dir.join("words");
    let words =
        "app\nbook\ncheck\nclawed\ncloud\ncode\ncould\nfor\ngo\ngood\ngreat\nis\nMark\nmeeting\n\
        not\nopen\nplease\nrun\nsend\nthe\nthere\ntheir\nto\nwith\nI\nam\n";
    fs::write(&path, words).unwrap();
    path
}

fn swap(heard: &str, written: &str) -> Swap {
    Swap {
        heard: heard.into(),
        written: written.into(),
    }
}

#[test]
fn finds_the_paste_again_after_an_edit_and_more_typing() {
    let value = "Hi team, please open Murmer today. Thanks";
    let (place, pasted) = locate(value, "Please open Murmer today.").unwrap();
    assert_eq!(pasted, "please open Murmer today.");
    let edited = "Hi team, please open Murmur today. Thanks";
    assert_eq!(current(edited, &place), Some("please open Murmur today."));

    // At the end of the field, later typing belongs to the text but is no swap.
    let (place, pasted) = locate("Open Murmer", "Open Murmer").unwrap();
    let now = current("Open Murmur and then call me about it", &place).unwrap();
    assert!(swaps(&pasted, now).is_empty(), "the last word is ambiguous");
    let (place, pasted) = locate("Open Murmer now", "Open Murmer now").unwrap();
    let now = current("Open Murmur now and call me about it", &place).unwrap();
    assert_eq!(swaps(&pasted, now), [swap("Murmer", "Murmur")]);
}

#[test]
fn a_sent_cleared_or_rewritten_field_ends_the_check() {
    let (place, _) = locate("note: Open Murmer now", "Open Murmer now").unwrap();
    assert_eq!(current("", &place), None);
    assert_eq!(current("note: ", &place), None);
    assert_eq!(current("something else", &place), None);
    assert!(locate("something else", "Open Murmer now").is_none());
    assert!(locate("anything", "  ").is_none());
    // The nearest copy of the same surroundings wins.
    let value = "- a one\n- a two\n- a three";
    let (place, _) = locate(value, "two").unwrap();
    assert_eq!(current("- a one\n- a too\n- a three", &place), Some("too"));
}

#[test]
fn only_short_replacements_in_mostly_kept_text_are_swaps() {
    let pasted = "please send the clawed code notes to Marc for the meeting";
    assert_eq!(
        swaps(
            pasted,
            "please send the Claude Code notes to Mark for the meeting"
        ),
        [swap("clawed code", "Claude Code"), swap("Marc", "Mark")]
    );
    // Punctuation, additions and deletions are not spellings.
    assert!(swaps(
        pasted,
        "please send the clawed code notes, to Marc for the meeting!"
    )
    .is_empty());
    assert!(swaps(pasted, "please send all the clawed code notes to Marc").is_empty());
    assert!(swaps(pasted, "forget it, something else entirely came up today").is_empty());
    assert!(swaps(pasted, "").is_empty());
}

#[test]
fn learns_names_and_terms_but_never_ordinary_words() {
    let dir = tempfile::tempdir().unwrap();
    let list = list(dir.path());
    let ok = |heard: &str, written: &str| {
        let text = format!("please open {heard} for the meeting");
        worth_learning(&swap(heard, written), &text, &text, &list)
    };
    assert!(ok("Murmer", "Murmur"));
    assert!(ok("clawed code", "Claude Code"));
    assert!(ok("Marc", "Mark"), "a capital inside a sentence is a name");
    assert!(ok("kubernetis", "kubernetes"));
    for (heard, written) in [
        ("book", "MacBook"), // would rewrite every "book"
        ("there", "their"),  // ordinary words
        ("good", "great"),
        ("could not", "couldn't"),
        ("I am", "I'm"),
        ("murmur", "Murmur"),     // saved spellings ignore case
        ("Murmer", "Kubernetes"), // a different word
        ("42", "Murmur"),
        ("running", "Ronning"),
    ] {
        assert!(!ok(heard, written), "{heard} -> {written}");
    }
    // A capital that only starts the sentence is no sign of a name.
    let text = "Clawed code is great. Clawed code is there";
    assert!(!worth_learning(
        &swap("Clawed code", "Cloud code"),
        text,
        text,
        &list
    ));
    // What the engine wrote was already changed by another rule.
    assert!(!worth_learning(
        &swap("Murmer", "Murmur"),
        "open mermaid",
        "open Murmer",
        &list
    ));
    // No word list: nothing can be judged, so nothing is learned.
    let text = "please open Murmer now";
    assert!(!worth_learning(
        &swap("Murmer", "Murmur"),
        text,
        text,
        Path::new("/nonexistent")
    ));
}

#[test]
fn three_corrections_in_a_row_teach_a_spelling_once() {
    let dir = tempfile::tempdir().unwrap();
    let (list, path) = (list(dir.path()), path(dir.path()));
    let text = "please open Murmer for the meeting";
    let fixed = "please open Murmur for the meeting";
    let record = |now_text: &str, now_ms| {
        record_with(&path, text, text, now_text, now_ms, || true, &list).unwrap()
    };
    assert!(!record(fixed, 1));
    assert!(!record(fixed, 2));
    assert!(!record(text, 3), "left as heard: start again");
    assert!(!record(fixed, 4));
    assert!(!record(fixed, 5));
    assert!(take_ready(&path).unwrap().is_empty());
    assert!(record(fixed, 6));
    assert_eq!(take_ready(&path).unwrap(), [swap("Murmer", "Murmur")]);
    assert!(take_ready(&path).unwrap().is_empty());
    for now_ms in 7..12 {
        assert!(
            !record(fixed, now_ms),
            "a deleted spelling is not saved again"
        );
    }
    forget(&path);
    assert!(!path.exists());
}

#[test]
fn a_disagreement_starts_again_and_old_counts_expire() {
    let dir = tempfile::tempdir().unwrap();
    let (list, path) = (list(dir.path()), path(dir.path()));
    let text = "please open Murmer for the meeting";
    let record = |written: &str, now_ms| {
        let now_text = format!("please open {written} for the meeting");
        record_with(&path, text, text, &now_text, now_ms, || true, &list).unwrap()
    };
    record("Murmur", 1);
    record("Murmur", 2);
    record("Murmar", 3);
    assert!(!record("Murmur", 4));
    assert_eq!(load(&path).pairs.len(), 1);
    record("Murmur", 5);
    assert!(!record("Murmar", 6 + FORGET_AFTER_MS));
    assert_eq!(load(&path).pairs.len(), 1);
}

#[test]
fn nothing_is_written_once_the_setting_is_off_and_the_file_is_private() {
    let dir = tempfile::tempdir().unwrap();
    let (list, path) = (list(dir.path()), path(dir.path()));
    let text = "please open Murmer for the meeting";
    let fixed = "please open Murmur for the meeting";
    assert!(!record_with(&path, text, text, fixed, 1, || false, &list).unwrap());
    assert!(!path.exists());
    // An unedited dictation writes nothing either.
    record_with(&path, text, text, text, 1, || true, &list).unwrap();
    assert!(!path.exists());
    record_with(&path, text, text, fixed, 1, || true, &list).unwrap();
    use std::os::unix::fs::PermissionsExt;
    assert_eq!(
        fs::metadata(&path).unwrap().permissions().mode() & 0o777,
        0o600
    );
    let stored = fs::read_to_string(&path).unwrap();
    assert!(
        !stored.contains("meeting"),
        "only the swapped words are stored"
    );
}

#[test]
fn the_system_word_list_knows_common_inflections() {
    let list = Path::new(WORD_LIST);
    if !list.exists() {
        return;
    }
    let words = [
        "running",
        "books",
        "tried",
        "stopped",
        "murmer",
        "kubernetes",
    ]
    .map(String::from);
    assert_eq!(
        ordinary(&words, list),
        [true, true, true, true, false, false]
    );
}
