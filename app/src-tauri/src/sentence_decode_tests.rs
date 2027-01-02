#![cfg(test)]
use super::*;

const S: usize = 16_000;

fn snapshot(segments: &[Bounds], scored_samples: usize) -> StreamSnapshot {
    StreamSnapshot {
        segments: segments.to_vec(),
        scored_samples,
    }
}

/// Every sample differs, so shifted audio never compares equal.
fn raw(len: usize) -> Vec<f32> {
    (0..len).map(|index| index as f32).collect()
}

fn session() -> SentenceDecode {
    let mut session = SentenceDecode::default();
    session.begin(1);
    session
}

/// Offer `segments`, and record `text` for whatever is to be decoded. Returns
/// the length of that audio.
fn step(session: &mut SentenceDecode, segments: &[Bounds], text: &str) -> Option<usize> {
    let end = segments.last().unwrap().1;
    let plan = session.plan(1, &snapshot(segments, end + EDGE_MARGIN))?;
    let ready = session.take_ready(1, &plan, &raw(end + EDGE_MARGIN)[plan.raw_start()..])?;
    session.commit(1, ready.end, Ok(text.into()));
    Some(ready.samples.len())
}

fn kept(segments: &[Bounds]) -> Vec<f32> {
    let raw = raw(segments.last().unwrap().1);
    fill_gaps(segments)
        .iter()
        .flat_map(|&(start, end)| raw[start..end].to_vec())
        .collect()
}

/// 7, 8, 8 and 8 s of speech, each 1 s after the one before.
const A: Bounds = (S, 8 * S);
const B: Bounds = (9 * S, 17 * S);
const C: Bounds = (18 * S, 26 * S);
const D: Bounds = (27 * S, 35 * S);

#[test]
fn trusted_text_is_left_out_except_for_its_end() {
    let mut session = session();
    assert_eq!(step(&mut session, &[A], " One two. "), Some(7 * S));
    let text = "One two. Three four.";
    assert_eq!(step(&mut session, &[A, B], text), Some(16 * S));
    // Only 7 s are trusted, and that much is needed for what follows.
    let text = "One two. Three four. Five six.";
    assert_eq!(step(&mut session, &[A, B, C], text), Some(25 * S));
    // Now 16 s are: the first 7 are not decoded again.
    let text = "Three four. Five six. Seven.";
    assert_eq!(step(&mut session, &[A, B, C, D], text), Some(27 * S));
    let last = (35 * S + 8_000, 37 * S);
    assert_eq!(
        session.take_final(1, &kept(&[A, B, C, D, last])),
        Ok(Finished {
            text: "One two. Three four.".into(),
            rest: Some(16 * S),
            sentences: 3,
            known: "Five six.".into(),
            heard: "Seven.".into(),
        })
    );
    // Used once.
    assert_eq!(session.take_final(1, &[]), Err(Reason::Inactive));
}

#[test]
fn nothing_is_left_when_the_last_decode_heard_everything() {
    let mut session = session();
    step(&mut session, &[A], "One two.");
    step(&mut session, &[A, B], "One two. Three and");
    let finished = session.take_final(1, &kept(&[A, B])).unwrap();
    assert_eq!(finished.text, "One two. Three and");
    assert_eq!((finished.rest, finished.sentences), (None, 1));
}

#[test]
fn a_pause_for_thought_does_not_end_a_sentence() {
    let mut session = session();
    step(&mut session, &[A], "I think we should go.");
    step(&mut session, &[A, B], "I think we should go home. Now.");
    let finished = session.take_final(1, &kept(&[A, B, C])).unwrap();
    assert_eq!(finished.known, "I think we should go");
    assert_eq!(finished.heard, "home. Now.");
    assert_eq!(finished.rest, Some(0));
}

#[test]
fn a_short_dictation_is_always_decoded_whole() {
    let (a, b) = ((0, 5 * S), (6 * S, 11 * S));
    let mut session = session();
    step(&mut session, &[a], "One.");
    step(&mut session, &[a, b], "One. Two.");
    assert!(session.parts.is_empty());
    let audio = kept(&[a, b, (12 * S, 13 * S)]);
    assert_eq!(session.take_final(1, &audio), Err(Reason::NoSentence));
}

#[test]
fn a_place_is_trusted_once_enough_speech_after_it_was_heard() {
    let (b, c) = ((9 * S, 15 * S), (15 * S + 8_000, 18 * S));
    let mut session = session();
    step(&mut session, &[A], "One.");
    step(&mut session, &[A, b], "One. Two.");
    // 3 s after the second place, 11 s after the first.
    step(&mut session, &[A, b, c], "One. Two. Three.");
    assert_eq!(session.cut, 7 * S);
    let open = [(14 * S, "Two.".into()), (17 * S, "Two. Three.".into())];
    assert_eq!(session.open, open);
    step(
        &mut session,
        &[A, b, c, (19 * S, 20 * S)],
        "One. Two. Three. Four.",
    );
    assert_eq!(session.cut, 14 * S);
}

#[test]
fn places_are_found_by_their_words() {
    let at = |later: &str, earlier| place(&later.split(' ').collect::<Vec<_>>(), earlier);
    let earlier = "He met Mark there on the old bridge.";
    // Case, punctuation and earlier words may change.
    let later = "Well, he met Marc there on the old bridge, It rained.";
    assert_eq!(at(later, earlier), Some(9));
    // The end reads differently, or is somewhere else.
    assert_eq!(
        at("He met Mark there on the bridge. It rained.", earlier),
        None
    );
    let later = "It was long ago, I think, when he met Mark there on the old bridge.";
    assert_eq!(at(later, earlier), None);
    // A short text has to match as a whole.
    assert_eq!(at("Oh yes. Go.", "Yes."), None);
    assert_eq!(at("yes, go.", "Yes."), Some(1));
    assert_eq!(at("Yes.", ""), None);
    assert_eq!(at("", "Yes."), None);

    let split = |known: &str, text| resume(known, text).unwrap();
    let (known, new) = split("We should go.", "We should go, and soon.");
    assert_eq!(
        (known.as_str(), new.as_str()),
        ("We should go,", "and soon.")
    );
    assert_eq!(split("", "Hello."), (String::new(), "Hello.".into()));
    assert_eq!(resume("We should go.", "They left."), None);
}

#[test]
fn known_speech_that_reads_differently_is_opened_again() {
    let long = "One two three four five six seven eight.";
    let known = || {
        let mut session = session();
        step(&mut session, &[A], "Zero.");
        step(&mut session, &[A, B], &format!("Zero. {long}"));
        step(&mut session, &[A, B, C], &format!("Zero. {long} Nine."));
        assert_eq!((session.parts.len(), session.cut), (2, 16 * S));
        session
    };
    // Only its last word changed: this decode is as good as the one before.
    let mut session = known();
    let text = "One two three four five six seven ate. Nine.";
    step(&mut session, &[A, B, C, D], text);
    assert_eq!((session.parts.len(), session.cut), (1, 7 * S));
    let finished = session.take_final(1, &kept(&[A, B, C, D])).unwrap();
    assert_eq!(finished.text, format!("Zero. {text}"));

    // Something else entirely: it is not used, and the next one starts earlier.
    let mut session = known();
    step(&mut session, &[A, B, C, D], "Nothing like it. Nine.");
    assert_eq!((session.parts.len(), session.cut), (1, 7 * S));
    let finished = session.take_final(1, &kept(&[A, B, C, D])).unwrap();
    assert_eq!((finished.known.as_str(), finished.rest), ("Zero.", Some(0)));
}

#[test]
fn a_decode_starts_at_a_pause_or_after_enough_speech() {
    let session = session();
    let plan = |segments: &[Bounds], scored| session.plan(1, &snapshot(segments, scored));
    assert!(plan(&[], 60 * S).is_none());
    // Any speech will do at a pause that is going on.
    assert!(plan(&[(0, S)], S + QUIET - 1).is_none());
    assert!(plan(&[(0, S)], S + QUIET).is_some());
    // The latest pause is used; a short gap is not one.
    let end = 5 * S / 2;
    let next = end + MIN_PAUSE;
    let two = [(0, end), (next, next + S)];
    assert_eq!(plan(&two, next + S).unwrap().spans, two[..1]);
    let close = [(0, end), (next - 1, next + S)];
    assert!(plan(&close, next + S).is_none());
    // After enough speech, the short gap will do.
    let long = [(0, ANY_GAP), (ANY_GAP + 10, ANY_GAP + S)];
    assert_eq!(plan(&long, ANY_GAP + S).unwrap().spans, long[..1]);
}

#[test]
fn speech_without_a_pause_is_cut_where_it_is_quietest() {
    let mut session = session();
    let talking = |end| snapshot(&[(S, end)], end);
    assert_eq!(
        session.plan(1, &talking(S + TALKING + EDGE_MARGIN - 1)),
        None
    );
    let end = 6 * S + EDGE_MARGIN;
    let plan = session.plan(1, &talking(end)).unwrap();
    assert_eq!(
        (plan.spans.as_slice(), plan.talking),
        ([(S, 6 * S)].as_slice(), true)
    );
    let mut audio = vec![1.0; end];
    audio[86_000..87_000].fill(0.0);
    let ready = session.take_ready(1, &plan, &audio[S..]).unwrap();
    assert!((86_000..87_000).contains(&session.taken));
    assert_eq!(ready.samples, audio[S..session.taken]);
    session.commit(1, ready.end, Ok("One two thr".into()));
    // What follows is added from there, also when the segment ends.
    let plan = session.plan(1, &snapshot(&[(S, 15 * S)], 16 * S)).unwrap();
    assert_eq!((plan.spans[0].0, plan.talking), (session.taken, false));
    let ready = session.take_ready(1, &plan, &vec![1.0; 16 * S][plan.raw_start()..]);
    session.commit(1, ready.unwrap().end, Ok("One two three four.".into()));
    // The place is found although its last word was cut in half.
    assert_eq!(session.parts, [(0, "One two three".into())]);
}

#[test]
fn a_short_gap_between_words_is_decoded_too() {
    // Quiet words scored as silence: 0.4 s, then a gap one sample too long.
    let next = 33 * S + KEEP_GAP + 1;
    let segments = [(S, 20 * S), (20 * S + 6_400, 33 * S), (next, next + 10 * S)];
    let filled = [(S, 20 * S), (20 * S, 33 * S), (next, next + 10 * S)];
    assert_eq!(fill_gaps(&segments), filled);
    assert_eq!(fill_gaps(&[]), []);

    let mut session = session();
    assert_eq!(step(&mut session, &segments[..2], "One."), Some(32 * S));
    assert_eq!(step(&mut session, &segments, "One. Two."), Some(42 * S));
    // The gap after an earlier decode belongs to what follows it.
    let last = (next + 11 * S, next + 12 * S);
    let audio = kept(&[segments[0], segments[1], segments[2], last]);
    assert_eq!(audio.len(), 44 * S);
    assert!(session.take_final(1, &audio).is_ok());
}

#[test]
fn a_rest_that_lost_its_punctuation_disagrees() {
    let heard = "We went anyway, of course, and for an hour, the sky stayed clear. Then the \
                 wind picked up, the boat started rocking, and we ran back, laughing the whole.";
    let full = format!("{} whole way home.", heard.trim_end_matches(" whole."));
    assert!(agrees(heard, &full));
    // One comma less, and one more word, are fine.
    assert!(agrees(heard, &full.replace("anyway, of", "anyway of")));
    assert!(agrees(heard, &full.replace("the boat", "the old boat")));
    assert!(!agrees(heard, &full.replace([',', '.'], "").to_lowercase()));
    assert!(!agrees(
        heard,
        "Then the wind picked up, the boat started rocking."
    ));
    // Too little to tell.
    assert!(agrees("", "Anything."));
    assert!(agrees("Then we left", "They laughed."));
}

#[test]
fn speech_that_cannot_be_left_out_is_decoded_less_often() {
    let mut session = session();
    let long = (0, 64 * S);
    step(&mut session, &[long], "a");
    let now = |more| [long, (67 * S, 67 * S + more)];
    assert_eq!(step(&mut session, &now(3 * S), "a"), None);
    assert_eq!(step(&mut session, &now(4 * S), "b"), Some(68 * S));
}

#[test]
fn anything_unexpected_means_the_whole_clip() {
    let finished = || {
        let mut session = session();
        step(&mut session, &[A], "One.");
        step(&mut session, &[A, B], "One. Two.");
        session
    };
    // The final voice detection kept other audio.
    let mut other = kept(&[A, B, C]);
    other[7] += 1.0;
    assert_eq!(finished().take_final(1, &other), Err(Reason::AudioMismatch));
    let shorter = kept(&[A]);
    assert_eq!(
        finished().take_final(1, &shorter),
        Err(Reason::AudioMismatch)
    );

    let mut failed = finished();
    let end = failed.kept.len();
    failed.commit(1, end, Err("gone".into()));
    assert_eq!(
        failed.take_final(1, &kept(&[A, B, C])),
        Err(Reason::DecodeError)
    );

    let mut reset = session();
    let plan = reset.plan(1, &snapshot(&[A], 40 * S)).unwrap();
    assert!(reset.take_ready(1, &plan, &[0.0; 10]).is_none());
    assert_eq!(reset.take_final(1, &kept(&[A])), Err(Reason::BufferReset));

    let mut cancelled = finished();
    cancelled.clear(1);
    assert_eq!(
        cancelled.take_final(1, &kept(&[A, B])),
        Err(Reason::Inactive)
    );
}

#[test]
fn a_recording_never_touches_another_ones_sentences() {
    let mut session = session();
    let plan = session.plan(1, &snapshot(&[A], 40 * S)).unwrap();
    let ready = session.take_ready(1, &plan, &raw(40 * S)[S..]).unwrap();
    session.begin(2);
    session.begin(1);
    // The old recording's decode ends late.
    session.commit(1, ready.end, Ok("Old.".into()));
    session.clear(1);
    session.fail(1, Reason::DecodeError);
    assert!(session.is_active(2) && session.open.is_empty() && session.kept.is_empty());
    assert_eq!(session.take_final(1, &kept(&[A])), Err(Reason::Inactive));
    assert_eq!(session.take_final(2, &kept(&[A])), Err(Reason::NoSentence));
}
