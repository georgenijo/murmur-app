//! Read-time detection of remote speech that the microphone re-recorded.
//!
//! When a meeting plays through the Mac's speakers and echo cancellation is
//! off, the microphone hears every remote line, so the Me channel transcribes
//! a second copy of each Them passage. This module marks such a Me segment
//! with the Them segment it repeats. Nothing is stored or deleted: the raw
//! segment, its text, and its audio stay as recorded, and the mark is
//! recomputed from finalized text each time a transcript is read.
//!
//! The rule is deliberately narrow so genuine speech survives. A Me segment is
//! an echo only when it overlaps Them speech in time and almost every one of
//! its words appears, in order, in that overlapping Them text. Talking over
//! the remote side, answering right after it, or repeating it later keeps the
//! Me segment visible.

use crate::meeting_store::{MeetingSegment, MeetingSegmentStatus, MeetingSpeaker};

/// Slack for chunk boundaries that VAD places independently on each channel.
pub(crate) const ECHO_TIME_TOLERANCE_MS: u64 = 1_500;
/// Extra time around a segment that can hold every segment its echo decision
/// depends on: one chunk (about 15.5 s) on each side plus the tolerance.
pub(crate) const ECHO_CONTEXT_MARGIN_MS: u64 = 40_000;
/// Short replies ("yes", "sounds good") are too easy to say at the same moment
/// as the remote side, so they are never hidden.
const MIN_ECHO_WORDS: usize = 3;
/// At least 80% of the Me words must be found in order in the Them text.
const MATCH_NUMERATOR: usize = 4;
const MATCH_DENOMINATOR: usize = 5;
/// Bounds the quadratic comparison for pathological segments.
const MAX_COMPARED_WORDS: usize = 512;
/// Two words this long or longer match when one starts with the other, so a
/// re-recorded "check list" still lines up with "checklist".
const MIN_PREFIX_MATCH_CHARS: usize = 4;

/// Sets `echo_of_segment_id` on every Me segment that repeats overlapping Them
/// speech, and clears it everywhere else.
pub(crate) fn mark_speaker_echoes(segments: &mut [MeetingSegment]) {
    let remote: Vec<(i64, u64, u64, Vec<String>)> = segments
        .iter()
        .filter(|segment| {
            segment.speaker == MeetingSpeaker::Them && segment.status == MeetingSegmentStatus::Final
        })
        .map(|segment| {
            (
                segment.id,
                segment.start_ms,
                segment.end_ms,
                words(&segment.text),
            )
        })
        .collect();
    for segment in segments.iter_mut() {
        segment.echo_of_segment_id = None;
        if segment.speaker != MeetingSpeaker::Me || segment.status != MeetingSegmentStatus::Final {
            continue;
        }
        let spoken = words(&segment.text);
        if spoken.len() < MIN_ECHO_WORDS {
            continue;
        }
        let window_start = segment.start_ms.saturating_sub(ECHO_TIME_TOLERANCE_MS);
        let window_end = segment.end_ms.saturating_add(ECHO_TIME_TOLERANCE_MS);
        let mut overlapping: Vec<&(i64, u64, u64, Vec<String>)> = remote
            .iter()
            .filter(|(_, start, end, _)| *start <= window_end && *end >= window_start)
            .collect();
        if overlapping.is_empty() {
            continue;
        }
        overlapping.sort_by_key(|(id, start, _, _)| (*start, *id));
        let heard: Vec<&str> = overlapping
            .iter()
            .flat_map(|(_, _, _, words)| words.iter().map(String::as_str))
            .collect();
        let spoken: Vec<&str> = spoken.iter().map(String::as_str).collect();
        let matched = ordered_matches(&spoken, &heard);
        if matched * MATCH_DENOMINATOR < spoken.len() * MATCH_NUMERATOR {
            continue;
        }
        segment.echo_of_segment_id = overlapping
            .iter()
            .max_by_key(|(id, start, end, _)| {
                let overlap = (*end)
                    .min(segment.end_ms)
                    .saturating_sub((*start).max(segment.start_ms));
                (overlap, std::cmp::Reverse(*id))
            })
            .map(|(id, _, _, _)| *id);
    }
}

fn words(text: &str) -> Vec<String> {
    text.split(|character: char| !character.is_alphanumeric())
        .filter(|word| !word.is_empty())
        .take(MAX_COMPARED_WORDS)
        .map(str::to_lowercase)
        .collect()
}

fn same_word(left: &str, right: &str) -> bool {
    if left == right {
        return true;
    }
    let (short, long) = if left.len() <= right.len() {
        (left, right)
    } else {
        (right, left)
    };
    short.chars().count() >= MIN_PREFIX_MATCH_CHARS && long.starts_with(short)
}

/// Longest common subsequence length of two word lists.
fn ordered_matches(spoken: &[&str], heard: &[&str]) -> usize {
    let mut previous = vec![0usize; heard.len() + 1];
    let mut current = vec![0usize; heard.len() + 1];
    for word in spoken {
        for (index, candidate) in heard.iter().enumerate() {
            current[index + 1] = if same_word(word, candidate) {
                previous[index] + 1
            } else {
                previous[index + 1].max(current[index])
            };
        }
        std::mem::swap(&mut previous, &mut current);
    }
    previous[heard.len()]
}

#[cfg(test)]
mod tests {
    use super::*;

    fn segment(
        id: i64,
        speaker: MeetingSpeaker,
        start_ms: u64,
        end_ms: u64,
        text: &str,
    ) -> MeetingSegment {
        MeetingSegment {
            id,
            session_id: "meeting".into(),
            speaker,
            remote_speaker_id: None,
            sequence: id as u64,
            start_ms,
            end_ms,
            status: MeetingSegmentStatus::Final,
            text: text.into(),
            audio_available: false,
            error_code: None,
            echo_of_segment_id: None,
        }
    }

    fn echoes(segments: &mut [MeetingSegment]) -> Vec<(i64, Option<i64>)> {
        mark_speaker_echoes(segments);
        segments
            .iter()
            .map(|segment| (segment.id, segment.echo_of_segment_id))
            .collect()
    }

    #[test]
    fn laptop_speaker_echo_of_each_remote_line_is_marked() {
        let mut segments = vec![
            segment(
                1,
                MeetingSpeaker::Them,
                1_000,
                3_200,
                "Next item is the launch checklist.",
            ),
            segment(
                2,
                MeetingSpeaker::Me,
                1_150,
                3_400,
                "next item is the launch check list",
            ),
            segment(
                3,
                MeetingSpeaker::Them,
                5_000,
                7_000,
                "Can everyone see the budget sheet?",
            ),
            segment(
                4,
                MeetingSpeaker::Me,
                4_800,
                7_300,
                "Can everyone see the budget sheet",
            ),
        ];
        assert_eq!(
            echoes(&mut segments),
            vec![(1, None), (2, Some(1)), (3, None), (4, Some(3))]
        );
    }

    #[test]
    fn echo_split_across_two_remote_chunks_is_marked() {
        let mut segments = vec![
            segment(
                1,
                MeetingSpeaker::Them,
                0,
                15_000,
                "We shipped the beta to forty customers",
            ),
            segment(
                2,
                MeetingSpeaker::Them,
                15_000,
                18_000,
                "and the feedback was positive.",
            ),
            segment(
                3,
                MeetingSpeaker::Me,
                9_000,
                18_500,
                "forty customers and the feedback was positive",
            ),
        ];
        assert_eq!(
            echoes(&mut segments),
            vec![(1, None), (2, None), (3, Some(1))]
        );
    }

    #[test]
    fn user_talking_over_the_remote_side_is_kept() {
        let mut segments = vec![
            segment(
                1,
                MeetingSpeaker::Them,
                1_000,
                4_000,
                "Next item is the launch checklist.",
            ),
            segment(
                2,
                MeetingSpeaker::Me,
                1_500,
                4_200,
                "Sorry, can I jump in on the budget first?",
            ),
        ];
        assert_eq!(echoes(&mut segments), vec![(1, None), (2, None)]);
    }

    #[test]
    fn double_talk_with_echo_and_a_reply_in_one_chunk_is_kept() {
        let mut segments = vec![
            segment(
                1,
                MeetingSpeaker::Them,
                1_000,
                3_000,
                "Next item is the launch checklist.",
            ),
            segment(
                2,
                MeetingSpeaker::Me,
                1_100,
                6_000,
                "next item is the launch checklist yes I already sent the final draft to legal",
            ),
        ];
        assert_eq!(echoes(&mut segments), vec![(1, None), (2, None)]);
    }

    #[test]
    fn repeating_a_remote_line_later_is_kept() {
        let mut segments = vec![
            segment(
                1,
                MeetingSpeaker::Them,
                1_000,
                3_000,
                "Next item is the launch checklist.",
            ),
            segment(
                2,
                MeetingSpeaker::Me,
                6_000,
                8_000,
                "Next item is the launch checklist.",
            ),
        ];
        assert_eq!(echoes(&mut segments), vec![(1, None), (2, None)]);
    }

    #[test]
    fn short_replies_are_never_hidden() {
        let mut segments = vec![
            segment(1, MeetingSpeaker::Them, 1_000, 2_000, "Sounds good."),
            segment(2, MeetingSpeaker::Me, 1_100, 2_100, "Sounds good."),
        ];
        assert_eq!(echoes(&mut segments), vec![(1, None), (2, None)]);
    }

    #[test]
    fn unfinished_segments_and_stale_marks_are_not_echoes() {
        let mut pending_remote = segment(1, MeetingSpeaker::Them, 1_000, 3_000, "");
        pending_remote.status = MeetingSegmentStatus::Pending;
        let mut failed_me = segment(
            3,
            MeetingSpeaker::Me,
            1_000,
            3_000,
            "next item is the launch",
        );
        failed_me.status = MeetingSegmentStatus::Failed;
        let mut stale = segment(
            2,
            MeetingSpeaker::Me,
            1_000,
            3_000,
            "Next item is the launch checklist.",
        );
        stale.echo_of_segment_id = Some(9);
        let mut segments = vec![pending_remote, stale, failed_me];
        assert_eq!(echoes(&mut segments), vec![(1, None), (2, None), (3, None)]);
    }

    #[test]
    fn prefix_matching_needs_four_characters() {
        assert!(same_word("check", "checklist"));
        assert!(same_word("launched", "launch"));
        assert!(!same_word("the", "then"));
        assert!(!same_word("in", "into"));
        assert_eq!(ordered_matches(&["a", "b", "c"], &["c", "b", "a"]), 1);
    }
}
