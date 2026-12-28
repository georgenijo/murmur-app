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

/// Each long enough to finish the sentence before it, with pauses long enough to
/// be left out, except where a test says so.
const A: Bounds = (S, 31 * S);
const B: Bounds = (34 * S, 64 * S);
const C: Bounds = (67 * S, 97 * S);

#[test]
fn a_sentence_is_finished_once_a_later_decode_reads_it_the_same() {
    let mut session = session();
    assert_eq!(step(&mut session, &[A], " One two. "), Some(30 * S));
    assert_eq!(step(&mut session, &[A, B], "One two. Three."), Some(60 * S));
    // The first sentence is no longer decoded.
    assert_eq!(step(&mut session, &[A, B, C], "Three. Four."), Some(60 * S));
    let last = (100 * S, 100 * S + 5_000);
    assert_eq!(
        session.take_final(1, &kept(&[A, B, C, last])),
        Ok(Finished {
            text: "One two. Three.".into(),
            rest: Some(60 * S),
            sentences: 2,
            heard: "Four.".into(),
        })
    );
    // Used once.
    assert_eq!(session.take_final(1, &[]), Err(Reason::Inactive));
}

#[test]
fn nothing_is_left_when_the_last_decode_heard_everything() {
    let mut session = session();
    step(&mut session, &[A], "One.");
    step(&mut session, &[A, B], "One. Two and");
    let finished = session.take_final(1, &kept(&[A, B])).unwrap();
    assert_eq!(
        (finished.text.as_str(), finished.rest),
        ("One. Two and", None)
    );
}

#[test]
fn a_pause_for_thought_does_not_end_a_sentence() {
    for later in [
        "I think we should go.",
        "I think we should, Go.",
        "I think we should.",
    ] {
        let mut session = session();
        step(&mut session, &[A], "I think we should.");
        assert_eq!(step(&mut session, &[A, B], later), Some(60 * S));
        // Everything is still open.
        assert_eq!(step(&mut session, &[A, B, C], "x"), Some(90 * S));
        let more = kept(&[A, B, C, (100 * S, 101 * S)]);
        assert_eq!(session.take_final(1, &more), Err(Reason::NoSentence));
    }
}

#[test]
fn the_latest_finished_sentence_wins_and_later_decodes_stay_usable() {
    let mut session = session();
    step(&mut session, &[A], "One.");
    step(&mut session, &[A, B], "One, two.");
    step(&mut session, &[A, B, C], "One, two. Three.");
    let d = (100 * S, 130 * S);
    // "Three." is compared without the sentence before it.
    assert_eq!(
        step(&mut session, &[A, B, C, d], "Three. Four."),
        Some(60 * S)
    );
    let e = (133 * S, 134 * S);
    let finished = session.take_final(1, &kept(&[A, B, C, d, e])).unwrap();
    assert_eq!(finished.text, "One, two. Three.");
    assert_eq!(finished.rest, Some(90 * S));
}

#[test]
fn the_later_decode_may_correct_earlier_words() {
    let earlier = "He met Mark, there on the old bridge.";
    for later in [
        "He met Marc there on the old bridge. It rained.",
        "Well, he met Marc right there on the old bridge. It rained.",
    ] {
        let mut session = session();
        step(&mut session, &[A], earlier);
        step(&mut session, &[A, B], later);
        let finished = session.take_final(1, &kept(&[A, B, C])).unwrap();
        assert_eq!(format!("{} It rained.", finished.text), later);
        assert_eq!(finished.rest, Some(30 * S));
    }
    // The end reads differently, or is somewhere else.
    for later in [
        "He met Mark, there on the bridge. It rained.",
        "It was long ago, I think, when he met Mark, there on the old bridge. It rained.",
        "He met Mark, there on the old bridge.",
    ] {
        assert_eq!(split(later, earlier), None);
    }
    // A short sentence has to match as a whole.
    assert_eq!(split("Oh yes. Go.", "Yes."), None);
    assert_eq!(split("Yes. Go.", "Yes."), Some(("Yes.", "Go.")));
    assert_eq!(split("", "."), None);
    assert_eq!(split("", ""), None);
}

#[test]
fn only_a_real_pause_after_enough_speech_starts_a_decode() {
    let session = session();
    let plan = |segments: &[Bounds], scored| session.plan(1, &snapshot(segments, scored));
    assert!(plan(&[], 60 * S).is_none());
    // Too little speech, still speaking, then a pause.
    assert!(plan(&[(0, 2 * S - 1)], 9 * S).is_none());
    assert!(plan(&[(0, 3 * S)], 3 * S + EDGE_MARGIN - 1).is_none());
    assert!(plan(&[(0, 3 * S)], 3 * S + EDGE_MARGIN).is_some());
    // The latest pause is used; a short gap is not one.
    let next = 3 * S + MIN_PAUSE;
    let two = [(0, 3 * S), (next, next + S)];
    assert_eq!(plan(&two, next + S).unwrap().segments, two[..1]);
    let close = [(0, 3 * S), (next - 1, next + S)];
    assert!(plan(&close, next + S).is_none());
    // After enough speech, the short gap will do.
    let long = [(0, 5 * S), (5 * S + 10, 6 * S)];
    assert_eq!(plan(&long, 6 * S).unwrap().segments, long[..1]);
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
    let finished = session.take_final(1, &audio).unwrap();
    assert_eq!(
        (finished.text.as_str(), finished.rest),
        ("One.", Some(32 * S))
    );
}

#[test]
fn a_shorter_dictation_is_always_decoded_with_everything_said_before() {
    let segments = [(0, 10 * S), (13 * S, 23 * S), (26 * S, 35 * S)];
    let mut session = session();
    step(&mut session, &segments[..1], "One.");
    step(&mut session, &segments[..2], "One. Two.");
    let more = [segments[0], segments[1], (26 * S, 27 * S)];
    let mut stopped = SentenceDecode::default();
    std::mem::swap(&mut stopped, &mut session);
    assert_eq!(stopped.take_final(1, &kept(&more)), Err(Reason::NoSentence));

    // Without anything after the last decode, that decode is the result.
    let mut session = self::session();
    step(&mut session, &segments[..1], "One.");
    step(&mut session, &segments, "One. Two. Three.");
    let finished = session.take_final(1, &kept(&segments)).unwrap();
    assert_eq!(
        (finished.text.as_str(), finished.rest),
        ("One. Two. Three.", None)
    );
    assert_eq!(finished.sentences, 0);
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
fn a_long_open_sentence_is_decoded_less_often() {
    let mut session = session();
    let long = (0, 40 * S);
    step(&mut session, &[long], "a");
    let more = (43 * S, 46 * S);
    assert_eq!(step(&mut session, &[long, more], "a"), None);
    let more = (43 * S, 53 * S);
    assert_eq!(step(&mut session, &[long, more], "a"), Some(50 * S));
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
