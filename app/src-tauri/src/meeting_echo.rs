//! Read-time detection of remote speech that the microphone re-recorded.
//!
//! When a meeting plays through the Mac's speakers and echo cancellation is
//! off, the microphone hears remote speech too. An echo link is derived from
//! finalized text and capture timing. The original segment, text and audio
//! stay as recorded.

use std::cmp::Reverse;

use crate::meeting_audio::MAX_CHUNK_DURATION_MS;
use crate::meeting_store::{MeetingSegment, MeetingSegmentStatus, MeetingSpeaker};

/// Slack for chunk boundaries that VAD places independently on each channel.
pub(crate) const ECHO_TIME_TOLERANCE_MS: u64 = 1_500;
/// Extra time around a segment that can hold every segment its echo decision
/// depends on: one chunk (about 15.5 s) on each side plus the tolerance.
pub(crate) const ECHO_CONTEXT_MARGIN_MS: u64 = 40_000;
/// Short replies are common in double-talk. Require exact normalized text,
/// at least one tightly aligned boundary, and strong overlap. Allow the
/// other boundary to differ by one VAD analysis frame.
const SHORT_ANCHOR_SLACK_MS: u64 = 250;
const SHORT_BOUNDARY_SLACK_MS: u64 = 500;
/// Longer echoes may have less consistent VAD boundaries. Use tighter slack
/// for the onset so a later read-back does not match a whole remote line.
const LONG_START_SLACK_MS: u64 = 650;
const LONG_END_SLACK_MS: u64 = 1_000;
/// Word positions inside a chunk are estimates, not ASR timestamps.
const MAX_INTERIOR_SLACK_MS: u64 = 1_800;
/// Join nearby VAD chunks, not separate turns with a substantial gap.
const MAX_CHUNK_GAP_MS: u64 = 750;
/// Bound the work per Me segment, even for abnormally dense or long input.
const MAX_CANDIDATE_CHUNKS: usize = 64;
const MAX_COMPARED_WORDS: usize = 512;

struct RemoteChunk {
    id: i64,
    start_ms: u64,
    end_ms: u64,
    words: Vec<String>,
}

/// Sets `echo_of_segment_id` on every Me segment that repeats simultaneous Them
/// speech, and clears it everywhere else.
pub(crate) fn mark_speaker_echoes(segments: &mut [MeetingSegment]) {
    let remote = index_remote_chunks(segments);
    for segment in segments.iter_mut() {
        segment.echo_of_segment_id = None;
        if segment.speaker != MeetingSpeaker::Me || !comparable(segment) {
            continue;
        }
        let window = remote_window(&remote, segment);
        if window.is_empty() || window.len() > MAX_CANDIDATE_CHUNKS {
            continue;
        }
        let spoken = words(&segment.text);
        segment.echo_of_segment_id = match spoken.len() {
            1 | 2 => short_echo(segment, &spoken, window),
            3..=MAX_COMPARED_WORDS => long_echo(segment, &spoken, window),
            _ => None,
        };
    }
}

fn index_remote_chunks(segments: &[MeetingSegment]) -> Vec<RemoteChunk> {
    let mut remote: Vec<_> = segments
        .iter()
        .filter(|segment| segment.speaker == MeetingSpeaker::Them && comparable(segment))
        .filter_map(|segment| {
            let words = words(&segment.text);
            (!words.is_empty() && words.len() <= MAX_COMPARED_WORDS).then_some(RemoteChunk {
                id: segment.id,
                start_ms: segment.start_ms,
                end_ms: segment.end_ms,
                words,
            })
        })
        .collect();
    remote.sort_unstable_by_key(|chunk| (chunk.start_ms, chunk.id));
    remote
}

fn comparable(segment: &MeetingSegment) -> bool {
    segment.status == MeetingSegmentStatus::Final
        && (1..=MAX_CHUNK_DURATION_MS).contains(&segment.end_ms.saturating_sub(segment.start_ms))
}

/// All indexed chunks have a bounded duration. Binary searches on start times
/// avoid scanning the entire transcript for each Me segment.
fn remote_window<'a>(remote: &'a [RemoteChunk], segment: &MeetingSegment) -> &'a [RemoteChunk] {
    let earliest = segment
        .start_ms
        .saturating_sub(ECHO_TIME_TOLERANCE_MS + MAX_CHUNK_DURATION_MS);
    let latest = segment.end_ms.saturating_add(ECHO_TIME_TOLERANCE_MS);
    let first = remote.partition_point(|chunk| chunk.start_ms < earliest);
    let last = remote.partition_point(|chunk| chunk.start_ms <= latest);
    &remote[first..last]
}

fn words(text: &str) -> Vec<String> {
    text.split(|character: char| !character.is_alphanumeric())
        .filter(|word| !word.is_empty())
        .take(MAX_COMPARED_WORDS + 1)
        .map(str::to_lowercase)
        .collect()
}

fn overlap_ms(segment: &MeetingSegment, start_ms: u64, end_ms: u64) -> u64 {
    end_ms
        .min(segment.end_ms)
        .saturating_sub(start_ms.max(segment.start_ms))
}

fn longer_span_ms(segment: &MeetingSegment, start_ms: u64, end_ms: u64) -> u64 {
    (segment.end_ms - segment.start_ms).max(end_ms - start_ms)
}

fn short_echo(segment: &MeetingSegment, spoken: &[String], window: &[RemoteChunk]) -> Option<i64> {
    window
        .iter()
        .filter_map(|chunk| {
            let start_error = segment.start_ms.abs_diff(chunk.start_ms);
            let end_error = segment.end_ms.abs_diff(chunk.end_ms);
            (start_error <= SHORT_BOUNDARY_SLACK_MS
                && end_error <= SHORT_BOUNDARY_SLACK_MS
                && start_error.min(end_error) <= SHORT_ANCHOR_SLACK_MS
                && overlap_ms(segment, chunk.start_ms, chunk.end_ms) * 3
                    >= longer_span_ms(segment, chunk.start_ms, chunk.end_ms) * 2
                && spoken == chunk.words)
                .then_some((start_error + end_error, chunk.id))
        })
        .min()
        .map(|(_, id)| id)
}

fn long_echo(segment: &MeetingSegment, spoken: &[String], window: &[RemoteChunk]) -> Option<i64> {
    let earliest = segment.start_ms.saturating_sub(ECHO_TIME_TOLERANCE_MS);
    let nearby: Vec<_> = window
        .iter()
        .filter(|chunk| chunk.end_ms >= earliest)
        .collect();
    if nearby.iter().map(|chunk| chunk.words.len()).sum::<usize>() > MAX_COMPARED_WORDS {
        return None;
    }
    nearby
        .chunk_by(|left, right| right.start_ms <= left.end_ms.saturating_add(MAX_CHUNK_GAP_MS))
        .filter_map(|run| match_run(segment, spoken, run))
        .max()
        .map(|(_, _, Reverse(id))| id)
}

struct HeardWord<'a> {
    source: (u64, Reverse<i64>),
    text: &'a str,
    start_ms: u64,
    end_ms: u64,
    start_error: u64,
    can_start: bool,
    can_end: bool,
}

fn timed_words<'a>(segment: &MeetingSegment, run: &[&'a RemoteChunk]) -> Vec<HeardWord<'a>> {
    let mut heard = Vec::new();
    for &chunk in run {
        // Meeting segments carry VAD chunk boundaries, not per-word timing.
        // Interpolate only to locate partial matches in differently split
        // chunks. Give those estimates more slack than actual boundaries.
        let duration = chunk.end_ms - chunk.start_ms;
        let count = chunk.words.len() as u64;
        let source = (
            overlap_ms(segment, chunk.start_ms, chunk.end_ms),
            Reverse(chunk.id),
        );
        let interior_slack = (duration / count).min(MAX_INTERIOR_SLACK_MS);
        for (index, text) in chunk.words.iter().enumerate() {
            let index = index as u64;
            let start_ms = chunk.start_ms + duration * index / count;
            let end_ms = chunk.start_ms + duration * (index + 1) / count;
            let start_error = segment.start_ms.abs_diff(start_ms);
            let start_slack = if index == 0 {
                LONG_START_SLACK_MS
            } else {
                LONG_START_SLACK_MS.max(interior_slack)
            };
            let end_slack = if index + 1 == count {
                LONG_END_SLACK_MS
            } else {
                LONG_END_SLACK_MS.max(interior_slack)
            };
            heard.push(HeardWord {
                source,
                text,
                start_ms,
                end_ms,
                start_error,
                can_start: start_error <= start_slack,
                can_end: segment.end_ms.abs_diff(end_ms) <= end_slack,
            });
        }
    }
    heard
}

#[derive(Clone, Copy, Default)]
struct Match {
    len: usize,
    first: usize,
    // Among chunks that supply matched words, cite the largest overlap.
    source: (u64, Reverse<i64>),
}

/// Longest common subsequence anchored to plausible starts and ends of the
/// matched Them span. Requiring 60% overlap relative to the longer span also
/// rejects similar text spoken at substantially different speeds.
fn match_run(
    segment: &MeetingSegment,
    spoken: &[String],
    run: &[&RemoteChunk],
) -> Option<(usize, Reverse<u64>, Reverse<i64>)> {
    let word_count = run.iter().map(|chunk| chunk.words.len()).sum::<usize>();
    if word_count * 5 < spoken.len() * 4 {
        return None;
    }
    let heard = timed_words(segment, run);
    #[inline(always)]
    fn pick_better(a: Match, b: Match, heard: &[HeardWord<'_>]) -> Match {
        if a.len != b.len {
            return if a.len > b.len { a } else { b };
        }
        if a.len == 0 {
            return a;
        }
        let a_err = heard[a.first].start_error;
        let b_err = heard[b.first].start_error;
        if a_err != b_err {
            // Smaller start_error wins (Reverse(start_error)).
            return if a_err < b_err { a } else { b };
        }
        if a.source >= b.source {
            a
        } else {
            b
        }
    }
    let mut previous = vec![Match::default(); heard.len() + 1];
    let mut current = vec![Match::default(); heard.len() + 1];
    let mut best = None;
    for word in spoken {
        current[0] = Match::default();
        for (index, candidate) in heard.iter().enumerate() {
            let mut winner = pick_better(previous[index + 1], current[index], &heard);
            if same_word(word, candidate.text) {
                let prefix = previous[index];
                let matched = if prefix.len > 0 {
                    Match {
                        len: prefix.len + 1,
                        first: prefix.first,
                        source: prefix.source.max(candidate.source),
                    }
                } else if candidate.can_start {
                    Match {
                        len: 1,
                        first: index,
                        source: candidate.source,
                    }
                } else {
                    Match::default()
                };
                if matched.len > 0 {
                    winner = pick_better(winner, matched, &heard);
                    if candidate.can_end && matched.len * 5 >= spoken.len() * 4 {
                        let start = &heard[matched.first];
                        if start.start_ms < candidate.end_ms
                            && overlap_ms(segment, start.start_ms, candidate.end_ms) * 5
                                >= longer_span_ms(segment, start.start_ms, candidate.end_ms) * 3
                        {
                            let error =
                                start.start_error + segment.end_ms.abs_diff(candidate.end_ms);
                            best = best.max(Some((matched.len, Reverse(error), matched.source.1)));
                        }
                    }
                }
            }
            current[index + 1] = winner;
        }
        std::mem::swap(&mut previous, &mut current);
    }
    best
}

#[inline]
fn same_word(left: &str, right: &str) -> bool {
    if left == right {
        return true;
    }
    let (short, long) = if left.len() <= right.len() {
        (left, right)
    } else {
        (right, left)
    };
    // Fast byte-length and prefix check before any UTF-8 char counting.
    // A split compound such as "check list" still lines up with "checklist".
    if short.len() < 4 || !long.starts_with(short) {
        return false;
    }
    short.is_ascii() || short.chars().count() >= 4
}

#[cfg(test)]
mod fixtures;

#[cfg(test)]
mod tests {
    use super::*;

    pub(super) fn segment(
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
    fn short_replies_with_exact_text_and_aligned_boundaries_are_hidden() {
        let mut segments = vec![
            segment(1, MeetingSpeaker::Them, 1_000, 2_000, "Sounds good."),
            segment(2, MeetingSpeaker::Me, 1_100, 2_100, "Sounds good."),
        ];
        assert_eq!(echoes(&mut segments), vec![(1, None), (2, Some(1))]);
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
        let mut segments = vec![
            segment(1, MeetingSpeaker::Them, 1_000, 3_000, "red yellow green"),
            segment(2, MeetingSpeaker::Me, 1_000, 3_000, "green yellow red"),
        ];
        assert_eq!(echoes(&mut segments), vec![(1, None), (2, None)]);
    }
}
