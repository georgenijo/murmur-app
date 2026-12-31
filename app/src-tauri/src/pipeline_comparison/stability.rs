//! How steady live words are: the tick schedule the app follows while recording,
//! and how much of the text already on screen each new partial rewrites.
//!
//! Everything here counts words. No text leaves this module.

use serde::Serialize;

/// Live-words timing for one model, in the units the app uses.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) struct ReplaySchedule {
    pub interval_ms: f64,
    pub window_samples: usize,
    pub min_samples: usize,
    /// Rest after each decode, as a multiple of how long it took.
    pub idle_per_decode: f64,
}

/// One decode in a replay, in recording time.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) struct Tick {
    /// Samples recorded when the decode started.
    pub end: usize,
    pub start: usize,
    pub at_ms: f64,
}

impl Tick {
    /// The window dropped the beginning of the recording.
    pub fn clipped(&self) -> bool {
        self.start > 0
    }
}

/// Walks a finished clip as if it were being recorded. A tick that comes while
/// the previous decode still runs is skipped, as in the app.
pub(super) struct Replay {
    schedule: ReplaySchedule,
    total_samples: usize,
    next_tick: u32,
    busy_until_ms: f64,
    pub skipped: usize,
}

impl Replay {
    pub fn new(schedule: ReplaySchedule, total_samples: usize) -> Self {
        Self {
            schedule,
            total_samples,
            next_tick: 1,
            busy_until_ms: 0.0,
            skipped: 0,
        }
    }

    /// The next decode, or `None` once the recording has ended.
    pub fn next(&mut self) -> Option<Tick> {
        loop {
            let at_ms = f64::from(self.next_tick) * self.schedule.interval_ms;
            let end = (at_ms * super::SAMPLES_PER_MS) as usize;
            if end >= self.total_samples {
                return None;
            }
            self.next_tick += 1;
            if end < self.schedule.min_samples {
                continue;
            }
            if at_ms < self.busy_until_ms {
                self.skipped += 1;
                continue;
            }
            return Some(Tick {
                end,
                start: end.saturating_sub(self.schedule.window_samples),
                at_ms,
            });
        }
    }

    pub fn decoded(&mut self, tick: Tick, took_ms: f64) {
        self.busy_until_ms = tick.at_ms + took_ms * (1.0 + self.schedule.idle_per_decode);
    }
}

/// Words as shown, and folded so only a different word counts as a rewrite.
fn shown(text: &str) -> Vec<String> {
    text.split_whitespace().map(str::to_string).collect()
}

fn folded(text: &str) -> Vec<String> {
    text.split_whitespace()
        .map(|word| {
            word.chars()
                .filter(|character| character.is_alphanumeric())
                .flat_map(char::to_lowercase)
                .collect::<String>()
        })
        .filter(|word| !word.is_empty())
        .collect()
}

/// How many words of `before` the text `after` no longer shows in place.
///
/// Words added at the end of `after` are new speech and free. With `scrolled`,
/// words missing from the start of `before` left the trailing window and are
/// free too, as long as something still lines up after them.
fn rewritten(before: &[String], after: &[String], scrolled: bool) -> usize {
    #[derive(Clone, Copy)]
    struct Cell {
        score: i64,
        matches: usize,
        dropped: usize,
    }
    let better = |a: Cell, b: Cell| {
        if (b.score, b.matches) > (a.score, a.matches) {
            b
        } else {
            a
        }
    };
    let edge = |row: usize| Cell {
        score: if scrolled { 0 } else { -(row as i64) },
        matches: 0,
        dropped: if scrolled { row } else { 0 },
    };
    let mut previous: Vec<Cell> = (0..=after.len())
        .map(|column| Cell {
            score: -(column as i64),
            matches: 0,
            dropped: 0,
        })
        .collect();
    for (row, old) in before.iter().enumerate() {
        let mut current = vec![edge(row + 1); after.len() + 1];
        for (column, new) in after.iter().enumerate() {
            let same = old == new;
            let step = |cell: Cell, score: i64, matched: bool| Cell {
                score: cell.score + score,
                matches: cell.matches + usize::from(matched),
                dropped: cell.dropped,
            };
            let mut best = step(previous[column], if same { 1 } else { -1 }, same);
            best = better(best, step(previous[column + 1], -1, false));
            best = better(best, step(current[column], -1, false));
            current[column + 1] = best;
        }
        previous = current;
    }
    let end = previous
        .into_iter()
        .reduce(better)
        .expect("a row always has a first cell");
    if end.matches == 0 {
        return before.len();
    }
    before.len() - end.dropped - end.matches
}

/// Fewest word edits that turn `partial` into some stretch of `finished`.
fn errors_within(partial: &[String], finished: &[String]) -> usize {
    let mut row = vec![0; finished.len() + 1];
    for (index, left) in partial.iter().enumerate() {
        let mut diagonal = std::mem::replace(&mut row[0], index + 1);
        for (at, right) in finished.iter().enumerate() {
            let edits = (diagonal + usize::from(left != right))
                .min(row[at] + 1)
                .min(row[at + 1] + 1);
            diagonal = std::mem::replace(&mut row[at + 1], edits);
        }
    }
    row.into_iter().min().unwrap_or(0)
}

struct Partial {
    text: String,
    clipped: bool,
    shown_at_ms: f64,
}

#[derive(Default)]
pub(super) struct StabilityMeter {
    partials: Vec<Partial>,
    empty: usize,
    failed: usize,
    decode_ms: Vec<f64>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Stability {
    pub decodes: usize,
    pub skipped_ticks: usize,
    pub failed_decodes: usize,
    pub empty_partials: usize,
    pub partials: usize,
    /// Recording time when the first words were on screen.
    pub first_words_ms: Option<f64>,
    /// Partials that changed at least one word already on screen.
    pub partials_with_rewrites: usize,
    /// Words on screen that a later partial replaced or removed.
    pub rewritten_words: usize,
    /// The same, but a change of case or punctuation counts too.
    pub rewritten_shown_words: usize,
    pub final_words: usize,
    /// Word edits between each partial and the final text it covers.
    pub provisional_errors: usize,
    pub provisional_words: usize,
    pub last_partial_errors: usize,
    pub last_partial_words: usize,
    pub decode_median_ms: Option<f64>,
    pub decode_max_ms: Option<f64>,
    /// Decode time as a share of the recording's length.
    pub decode_duty: f64,
}

impl StabilityMeter {
    pub fn push(&mut self, tick: Tick, took_ms: f64, decoded: Result<String, String>) {
        self.decode_ms.push(took_ms);
        match decoded {
            Err(_) => self.failed += 1,
            Ok(text) if text.trim().is_empty() => self.empty += 1,
            Ok(text) => self.partials.push(Partial {
                text,
                clipped: tick.clipped(),
                shown_at_ms: tick.at_ms + took_ms,
            }),
        }
    }

    /// The first word of a trailing window is usually cut in half by it.
    fn whole_words(partial: &Partial, words: fn(&str) -> Vec<String>) -> Vec<String> {
        let mut words = words(&partial.text);
        if partial.clipped && !words.is_empty() {
            words.remove(0);
        }
        words
    }

    fn rewrites(&self, words: fn(&str) -> Vec<String>) -> Vec<usize> {
        self.partials
            .windows(2)
            .map(|pair| {
                rewritten(
                    &Self::whole_words(&pair[0], words),
                    &Self::whole_words(&pair[1], words),
                    pair[1].clipped,
                )
            })
            .collect()
    }

    pub fn finish(&self, final_text: &str, skipped_ticks: usize, audio_ms: f64) -> Stability {
        let finished = folded(final_text);
        let provisional: Vec<(usize, usize)> = self
            .partials
            .iter()
            .map(|partial| {
                let words = Self::whole_words(partial, folded);
                (errors_within(&words, &finished), words.len())
            })
            .collect();
        let rewrites = self.rewrites(folded);
        let last = provisional.last().copied().unwrap_or_default();
        Stability {
            decodes: self.decode_ms.len(),
            skipped_ticks,
            failed_decodes: self.failed,
            empty_partials: self.empty,
            partials: self.partials.len(),
            first_words_ms: self.partials.first().map(|partial| partial.shown_at_ms),
            partials_with_rewrites: rewrites.iter().filter(|words| **words > 0).count(),
            rewritten_words: rewrites.iter().sum(),
            rewritten_shown_words: self.rewrites(shown).iter().sum(),
            final_words: finished.len(),
            provisional_errors: provisional.iter().map(|(errors, _)| errors).sum(),
            provisional_words: provisional.iter().map(|(_, words)| words).sum(),
            last_partial_errors: last.0,
            last_partial_words: last.1,
            decode_median_ms: super::median(&self.decode_ms),
            decode_max_ms: self.decode_ms.iter().copied().reduce(f64::max),
            decode_duty: self.decode_ms.iter().sum::<f64>() / audio_ms,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SCHEDULE: ReplaySchedule = ReplaySchedule {
        interval_ms: 700.0,
        window_samples: 16_000 * 2,
        min_samples: 12_800,
        idle_per_decode: 0.0,
    };

    fn words(text: &str) -> Vec<String> {
        folded(text)
    }

    fn cost(before: &str, after: &str, scrolled: bool) -> usize {
        rewritten(&words(before), &words(after), scrolled)
    }

    #[test]
    fn appended_words_are_free_and_replaced_words_are_not() {
        assert_eq!(
            cost("please commit", "please commit these changes", false),
            0
        );
        assert_eq!(
            cost("please comet", "please commit these changes", false),
            1
        );
        assert_eq!(cost("one two three", "one three", false), 1);
        assert_eq!(cost("one two", "one new two", false), 0);
    }

    #[test]
    fn scrolled_words_are_free_only_when_the_rest_lines_up() {
        assert_eq!(cost("one two three four", "three four five", true), 0);
        assert_eq!(cost("one two three four", "three four five", false), 2);
        assert_eq!(cost("one two three", "seven eight nine", true), 3);
        assert_eq!(cost("one two three four", "three for five", true), 1);
    }

    #[test]
    fn partial_is_scored_against_the_stretch_it_covers() {
        let finished = words("one two three four five six");
        assert_eq!(errors_within(&words("three four"), &finished), 0);
        assert_eq!(errors_within(&words("three for five"), &finished), 1);
        assert_eq!(errors_within(&[], &finished), 0);
    }

    #[test]
    fn replay_waits_for_audio_and_skips_ticks_while_busy() {
        let mut replay = Replay::new(SCHEDULE, 16_000 * 4);
        // 700 ms is below the minimum, so the first decode is at 1.4 s.
        let first = replay.next().unwrap();
        assert_eq!(
            (first.at_ms, first.start, first.clipped()),
            (1_400.0, 0, false)
        );
        // Runs past the tick at 2.1 s but not the one at 2.8 s.
        replay.decoded(first, 900.0);
        let second = replay.next().unwrap();
        assert_eq!((second.at_ms, second.start), (2_800.0, 12_800));
        assert!(second.clipped());
        assert_eq!(replay.skipped, 1);
        replay.decoded(second, 10.0);
        assert_eq!(replay.next().unwrap().at_ms, 3_500.0);
        assert_eq!(replay.next(), None);
    }

    #[test]
    fn replay_rests_after_a_decode_when_the_model_asks_for_it() {
        let mut replay = Replay::new(
            ReplaySchedule {
                idle_per_decode: 4.0,
                ..SCHEDULE
            },
            16_000 * 10,
        );
        let first = replay.next().unwrap();
        replay.decoded(first, 200.0);
        assert_eq!(replay.next().unwrap().at_ms, 2_800.0);
        assert_eq!(replay.skipped, 1);
    }

    #[test]
    fn meter_reports_rewrites_and_first_words() {
        let mut replay = Replay::new(SCHEDULE, 16_000 * 4);
        let mut meter = StabilityMeter::default();
        for text in [
            "",
            "Please comet.",
            "Please commit these",
            "please commit these",
        ] {
            let Some(tick) = replay.next() else { break };
            replay.decoded(tick, 50.0);
            // Keep the window open so no word is treated as cut.
            meter.push(Tick { start: 0, ..tick }, 50.0, Ok(text.to_string()));
        }
        let stability = meter.finish("Please commit these changes.", replay.skipped, 4_000.0);
        assert_eq!(stability.decodes, 4);
        assert_eq!(stability.empty_partials, 1);
        assert_eq!(stability.partials, 3);
        assert_eq!(stability.first_words_ms, Some(2_150.0));
        assert_eq!(stability.partials_with_rewrites, 1);
        assert_eq!(stability.rewritten_words, 1);
        assert_eq!(stability.rewritten_shown_words, 2);
        assert_eq!(stability.provisional_errors, 1);
        assert_eq!(stability.last_partial_errors, 0);
        assert_eq!(stability.decode_duty, 0.05);
    }
}
