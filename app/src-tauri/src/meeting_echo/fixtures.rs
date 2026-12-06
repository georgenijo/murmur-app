//! Synthetic segment timelines. Each label is the exact expected Me → Them link.

use super::tests::segment;
use super::*;
use MeetingSpeaker::{Me, Them};

struct Fixture {
    name: &'static str,
    segments: Vec<MeetingSegment>,
    expected: Vec<(i64, i64)>,
}

fn fixtures() -> Vec<Fixture> {
    let robot = "The purple robot carries paper stars.";
    let checklist = "Please review the launch checklist before Friday.";
    let mut fixtures = vec![
        Fixture {
            name: "clean long echo and three short echoes",
            segments: vec![
                segment(1, Them, 1_000, 3_300, robot),
                segment(2, Me, 1_250, 3_500, robot),
                segment(3, Them, 5_000, 6_100, "Sounds good."),
                segment(4, Me, 5_100, 6_250, "sounds GOOD"),
                segment(5, Them, 7_000, 7_700, "Yes."),
                segment(6, Me, 7_150, 7_800, "yes"),
                segment(7, Them, 9_000, 10_100, "Okay, thanks."),
                // One channel keeps one more half-second VAD window.
                segment(8, Me, 9_000, 10_600, "okay thanks"),
            ],
            expected: vec![(2, 1), (4, 3), (6, 5), (8, 7)],
        },
        Fixture {
            name: "one remote chunk becomes two mic chunks (out of input order)",
            segments: vec![
                segment(3, Me, 3_450, 6_000, "bring yellow ribbons tomorrow"),
                segment(
                    1,
                    Them,
                    1_000,
                    5_800,
                    "The robots should also bring yellow ribbons tomorrow",
                ),
                segment(2, Me, 900, 3_600, "The robots should also"),
            ],
            expected: vec![(2, 1), (3, 1)],
        },
        Fixture {
            name: "two remote chunks become one mic chunk",
            segments: vec![
                segment(1, Them, 1_000, 3_100, "The robot should bring"),
                segment(2, Them, 3_450, 5_550, "the blue paper stars"),
                segment(
                    3,
                    Me,
                    1_100,
                    5_700,
                    "The robot should bring the blue paper stars",
                ),
            ],
            expected: vec![(3, 2)],
        },
        Fixture {
            name: "dropped word and compound mismatch on either channel",
            segments: vec![
                segment(1, Them, 1_000, 3_100, checklist),
                segment(
                    2,
                    Me,
                    1_100,
                    3_200,
                    "Please review the launch check list Friday",
                ),
                segment(
                    3,
                    Them,
                    6_000,
                    8_100,
                    "Please review the launch check list before Friday",
                ),
                segment(4, Me, 5_900, 8_250, checklist),
            ],
            expected: vec![(2, 1), (4, 3)],
        },
        Fixture {
            name: "headphones (only remote speech)",
            segments: vec![segment(1, Them, 1_000, 3_300, robot)],
            expected: vec![],
        },
        Fixture {
            name: "genuine simultaneous short reply and accidental short substring",
            segments: vec![
                segment(1, Them, 1_000, 1_790, "Yeah."),
                segment(2, Me, 1_430, 2_150, "yeah"),
                segment(3, Them, 4_000, 5_200, "Yes, of course."),
                segment(4, Me, 4_100, 5_100, "yes"),
                segment(5, Them, 7_000, 8_100, "Yeah."),
                segment(6, Me, 7_310, 8_410, "yeah"),
            ],
            expected: vec![],
        },
        Fixture {
            name: "reading aloud near the end and just after the source",
            segments: vec![
                segment(1, Them, 1_000, 3_100, robot),
                segment(2, Me, 2_750, 4_790, robot),
                segment(3, Them, 6_000, 8_000, checklist),
                segment(4, Me, 8_350, 10_500, checklist),
            ],
            expected: vec![],
        },
        Fixture {
            name: "same onset but much longer spoken copy",
            segments: vec![
                segment(1, Them, 1_000, 1_800, robot),
                segment(2, Me, 1_100, 2_500, robot),
            ],
            expected: vec![],
        },
        Fixture {
            name: "disconnected remote passages cannot explain a mic chunk",
            segments: vec![
                segment(1, Them, 1_000, 2_000, "The robots should bring"),
                segment(2, Them, 3_750, 4_850, "the blue paper stars"),
                segment(
                    3,
                    Me,
                    1_100,
                    4_900,
                    "The robots should bring the blue paper stars",
                ),
            ],
            expected: vec![],
        },
        Fixture {
            name: "later repetition and overlapping speech with different words",
            segments: vec![
                segment(1, Them, 1_000, 3_200, robot),
                segment(2, Me, 1_400, 3_400, "I would rather paint a mailbox"),
                segment(3, Me, 7_000, 9_200, robot),
            ],
            expected: vec![],
        },
    ];
    fixtures.push(long_meeting());
    fixtures
}

fn long_meeting() -> Fixture {
    let mut fixture = Fixture {
        name: "four hours with 4,800 segments",
        segments: Vec::new(),
        expected: Vec::new(),
    };
    for index in 0..2_400 {
        let start = index * 6_000;
        let source = (2 * index + 1) as i64;
        let mic = source + 1;
        fixture.segments.push(segment(
            source,
            Them,
            start,
            start + 2_000,
            "The tiny robot likes jam",
        ));
        let (offset, text) = match index % 3 {
            0 => (100, "The tiny robot likes jam"),
            1 => (1_700, "The tiny robot likes jam"),
            _ => (100, "My paper kite needs glue"),
        };
        fixture.segments.push(segment(
            mic,
            Me,
            start + offset,
            start + offset + 2_000,
            text,
        ));
        if index % 3 == 0 {
            fixture.expected.push((mic, source));
        }
    }
    fixture
}

#[test]
fn echo_fixture_labels() {
    for mut fixture in fixtures() {
        mark_speaker_echoes(&mut fixture.segments);
        let mut actual: Vec<_> = fixture
            .segments
            .iter()
            .filter_map(|segment| Some((segment.id, segment.echo_of_segment_id?)))
            .collect();
        actual.sort_unstable();
        assert_eq!(actual, fixture.expected, "{}", fixture.name);
    }
}

#[test]
fn links_to_a_chunk_that_supplied_matching_words() {
    let mut segments = vec![
        segment(1, Them, 1_000, 2_050, "The blue robots"),
        segment(2, Them, 2_200, 3_750, "Orange kites"),
        segment(3, Them, 3_850, 5_000, "need paper stars"),
        segment(4, Me, 1_100, 5_100, "The blue robots need paper stars"),
    ];
    mark_speaker_echoes(&mut segments);
    assert_eq!(segments[3].echo_of_segment_id, Some(3));
}

#[test]
fn four_hour_timeline_only_compares_local_chunks() {
    let fixture = long_meeting();
    let remote = index_remote_chunks(&fixture.segments);
    assert_eq!(remote.len(), 2_400);
    for mic in fixture
        .segments
        .iter()
        .filter(|segment| segment.speaker == Me)
    {
        assert!(remote_window(&remote, mic).len() <= 3);
    }
}

#[test]
fn leaves_speech_visible_when_comparison_limits_are_exceeded() {
    let mut dense = vec![segment(1, Me, 1_000, 2_000, "Yes.")];
    for id in 2..=(MAX_CANDIDATE_CHUNKS as i64 + 2) {
        dense.push(segment(id, Them, 1_000, 2_000, "Yes."));
    }
    mark_speaker_echoes(&mut dense);
    assert_eq!(dense[0].echo_of_segment_id, None);

    let overlong = "robot ".repeat(MAX_COMPARED_WORDS + 1);
    let mut verbose = vec![
        segment(1, Me, 1_000, 2_000, &overlong),
        segment(2, Them, 1_000, 2_000, &overlong),
    ];
    mark_speaker_echoes(&mut verbose);
    assert_eq!(verbose[0].echo_of_segment_id, None);
}
