//! Held-out comparison for the `MURMUR_EXPERIMENT_PERSONAL_ALIASES` rule.
//!
//! Saved spellings come from the training split through the shipping
//! learn-from-edits path, ordinary-word guard included. The held-out split then
//! runs through the live transform three times: without saved spellings, with
//! them (what Murmur does today), and with them plus the experiment. Every
//! sentence is synthetic, so the report may carry text.

use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::hint::black_box;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Instant;

use serde::{Deserialize, Serialize};

use super::FixtureProvenance;
use crate::benchmark::{default_delivery_context, percentile, word_errors};
use crate::learned_edits;
use crate::state::{DictationState, VocabularyEntry, VocabularyScope};
use crate::transcript_transform::{
    transform_transcript, TranscriptContext, TranscriptStageConfig, TranscriptTransformResources,
};
use crate::vocabulary_alias::CorrectionMatcherSet;

/// `learned_edits` saves a spelling after this many identical corrections.
const REPEATED_EDITS: u64 = 3;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Corpus {
    version: u32,
    provenance: FixtureProvenance,
    training: Vec<Edit>,
    held_out: Vec<HeldOut>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Edit {
    raw: String,
    corrected: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    SavedSpelling,
    Capitalized,
    Hyphenated,
    Joined,
    NewMishearing,
    OrdinaryProse,
    SavedPhraseInProse,
    HyphenatedPhraseInProse,
    Identifier,
}

impl Kind {
    /// The sentence holds a misheard term. The other kinds must stay as spoken.
    fn needs_correction(self) -> bool {
        matches!(
            self,
            Self::SavedSpelling
                | Self::Capitalized
                | Self::Hyphenated
                | Self::Joined
                | Self::NewMishearing
        )
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct HeldOut {
    id: String,
    kind: Kind,
    raw: String,
    expected: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub training_edits: usize,
    /// Heard and written spellings the shipping path agreed to save.
    pub learned: Vec<(String, String)>,
    pub no_saved_spellings: Arm,
    pub unchanged: Arm,
    pub experiment: Arm,
    pub cases: Vec<Case>,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Arm {
    pub corrected: Tally,
    pub false_corrections: Tally,
    pub word_errors: Tally,
    /// Sentences that came out as expected, by kind.
    pub right_by_kind: BTreeMap<Kind, Tally>,
    /// Sentences Verbatim changed. Must stay 0.
    pub verbatim_changes: usize,
    pub cost: Cost,
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Tally {
    pub count: usize,
    pub total: usize,
}

impl Tally {
    fn add(&mut self, hit: bool) {
        self.count += usize::from(hit);
        self.total += 1;
    }
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Cost {
    pub transform_p50_us: Option<f64>,
    pub transform_p95_us: Option<f64>,
    pub build_p50_us: Option<f64>,
    /// Heap held by one built matcher set.
    pub matcher_bytes: Option<usize>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Case {
    pub id: String,
    pub kind: Kind,
    pub raw: String,
    pub expected: String,
    pub no_saved_spellings: String,
    pub unchanged: String,
    pub experiment: String,
}

/// Compare the arms. `rounds` repeats the held-out split for timing; 0 skips it.
pub fn run(corpus: &Path, rounds: usize) -> Result<Report, String> {
    let corpus = load(corpus)?;
    let context = default_delivery_context();
    let plain = build(&[], false);
    let entries = learn(&corpus.training, &plain, &context)?;
    let sets = [plain, build(&entries, false), build(&entries, true)];

    let mut arms = [Arm::default(), Arm::default(), Arm::default()];
    let mut cases = Vec::with_capacity(corpus.held_out.len());
    let verbatim = TranscriptContext {
        stages: TranscriptStageConfig::verbatim(),
        ..context.clone()
    };
    for case in &corpus.held_out {
        let mut outputs = Vec::with_capacity(sets.len());
        for (set, arm) in sets.iter().zip(&mut arms) {
            let text = transform(set, &context, &case.raw)?;
            let right = text == case.expected;
            if case.kind.needs_correction() {
                arm.corrected.add(right);
            } else {
                arm.false_corrections.add(!right);
            }
            arm.right_by_kind.entry(case.kind).or_default().add(right);
            let (errors, words) = word_errors(&case.expected, &text);
            arm.word_errors.count += errors;
            arm.word_errors.total += words;
            arm.verbatim_changes += usize::from(transform(set, &verbatim, &case.raw)? != case.raw);
            outputs.push(text);
        }
        let mut outputs = outputs.into_iter();
        let mut next = || outputs.next().unwrap_or_default();
        cases.push(Case {
            id: case.id.clone(),
            kind: case.kind,
            raw: case.raw.clone(),
            expected: case.expected.clone(),
            no_saved_spellings: next(),
            unchanged: next(),
            experiment: next(),
        });
    }

    let inputs: [(&[VocabularyEntry], bool); 3] =
        [(&[], false), (&entries, false), (&entries, true)];
    measure(
        &mut arms,
        &sets,
        &inputs,
        &corpus.held_out,
        &context,
        rounds,
    )?;
    let [no_saved_spellings, unchanged, experiment] = arms;
    Ok(Report {
        training_edits: corpus.training.len(),
        learned: entries
            .iter()
            .flat_map(|entry| {
                let written = &entry.written;
                entry
                    .aliases
                    .iter()
                    .map(move |heard| (heard.clone(), written.clone()))
            })
            .collect(),
        no_saved_spellings,
        unchanged,
        experiment,
        cases,
    })
}

fn load(path: &Path) -> Result<Corpus, String> {
    let bytes =
        fs::read(path).map_err(|error| format!("Could not read {}: {error}", path.display()))?;
    let corpus: Corpus = serde_json::from_slice(&bytes)
        .map_err(|error| format!("Invalid corpus {}: {error}", path.display()))?;
    if corpus.version != 1 {
        return Err("unsupported corpus version; expected 1".into());
    }
    if corpus.provenance.contains_real_user_data {
        return Err("real-user data is forbidden in evaluator fixtures".into());
    }
    let training: HashSet<&str> = corpus.training.iter().map(|edit| &*edit.raw).collect();
    let mut ids = HashSet::new();
    for case in &corpus.held_out {
        if training.contains(&*case.raw) || !ids.insert(&*case.id) {
            return Err(format!("{}: repeated or not held out", case.id));
        }
        if !case.kind.needs_correction() && case.raw != case.expected {
            return Err(format!("{}: this kind must expect no change", case.id));
        }
    }
    Ok(corpus)
}

/// The matcher set `rebuild_correction_matcher` builds for default settings.
fn build(entries: &[VocabularyEntry], experiment: bool) -> CorrectionMatcherSet {
    let settings = DictationState::default();
    let terms: Vec<String> = if settings.code_vocab_enabled {
        crate::vocab::builtin_terms_prompt()
            .split_whitespace()
            .map(str::to_string)
            .collect()
    } else {
        Vec::new()
    };
    CorrectionMatcherSet::build_with_contextual_code_terms(
        &terms,
        entries,
        &[],
        settings.correction_fuzzy,
        settings.code_vocab_enabled,
        crate::vocabulary_alias::VocabularyExperiments {
            personal_alias_variants: experiment,
            ..Default::default()
        },
    )
}

fn transform(
    set: &CorrectionMatcherSet,
    context: &TranscriptContext,
    raw: &str,
) -> Result<String, String> {
    transform_transcript(
        raw.to_string(),
        context,
        TranscriptTransformResources {
            correction_matcher: Some(set.select(None)),
            ..TranscriptTransformResources::empty()
        },
    )
    .map(|output| output.text)
    .map_err(|error| error.to_string())
}

/// Replay the training edits through learn-from-edits in a throwaway store.
fn learn(
    training: &[Edit],
    plain: &CorrectionMatcherSet,
    context: &TranscriptContext,
) -> Result<Vec<VocabularyEntry>, String> {
    static RUN: AtomicU64 = AtomicU64::new(0);
    let store = std::env::temp_dir().join(format!(
        "murmur-personal-aliases-{}-{}.json",
        std::process::id(),
        RUN.fetch_add(1, Ordering::Relaxed)
    ));
    let learned = (|| {
        for edit in training {
            let pasted = transform(plain, context, &edit.raw)?;
            for time in 0..REPEATED_EDITS {
                learned_edits::record(&store, &edit.raw, &pasted, &edit.corrected, time, || true)?;
            }
        }
        learned_edits::take_ready(&store)
    })();
    let _ = fs::remove_file(&store);
    Ok(learned?
        .into_iter()
        .enumerate()
        .map(|(index, swap)| VocabularyEntry {
            id: format!("learned-{index}"),
            written: swap.written,
            aliases: vec![swap.heard],
            enabled: true,
            scope: VocabularyScope::Global,
        })
        .collect())
}

/// Arms take turns inside each round so drift on the machine hits them alike.
fn measure(
    arms: &mut [Arm; 3],
    sets: &[CorrectionMatcherSet; 3],
    inputs: &[(&[VocabularyEntry], bool); 3],
    cases: &[HeldOut],
    context: &TranscriptContext,
    rounds: usize,
) -> Result<(), String> {
    let mut transforms = [const { Vec::new() }; 3];
    let mut builds = [const { Vec::new() }; 3];
    for round in 0..rounds {
        for turn in 0..arms.len() {
            let arm = (round + turn) % arms.len();
            let (entries, experiment) = inputs[arm];
            let started = Instant::now();
            black_box(build(entries, experiment));
            builds[arm].push(started.elapsed().as_secs_f64() * 1e6);
            for case in cases {
                let started = Instant::now();
                black_box(transform(&sets[arm], context, &case.raw)?);
                transforms[arm].push(started.elapsed().as_secs_f64() * 1e6);
            }
        }
    }
    for (index, arm) in arms.iter_mut().enumerate() {
        let (entries, experiment) = inputs[index];
        arm.cost = Cost {
            transform_p50_us: percentile(&transforms[index], 0.5),
            transform_p95_us: percentile(&transforms[index], 0.95),
            build_p50_us: percentile(&builds[index], 0.5),
            matcher_bytes: (rounds > 0)
                .then(|| retained_bytes(|| build(entries, experiment)))
                .flatten(),
        };
    }
    Ok(())
}

/// Heap still in use after `make`, from the system allocator's own count.
#[cfg(target_os = "macos")]
fn retained_bytes<T>(make: impl FnOnce() -> T) -> Option<usize> {
    let in_use = || {
        let mut stats: libc::malloc_statistics_t = unsafe { std::mem::zeroed() };
        // SAFETY: a null zone asks for the sum over all zones; `stats` is valid.
        unsafe { libc::malloc_zone_statistics(std::ptr::null_mut(), &mut stats) };
        stats.size_in_use
    };
    let before = in_use();
    let made = make();
    let after = in_use();
    drop(black_box(made));
    after.checked_sub(before)
}

#[cfg(not(target_os = "macos"))]
fn retained_bytes<T>(_make: impl FnOnce() -> T) -> Option<usize> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn corpus() -> std::path::PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("eval/personal-aliases/v1.json")
    }

    fn tally(count: usize, total: usize) -> Tally {
        Tally { count, total }
    }

    #[test]
    #[cfg_attr(
        not(target_os = "macos"),
        ignore = "learning needs the macOS word list"
    )]
    fn held_out_split_shows_the_gain_and_the_cost_of_the_experiment() {
        let report = run(&corpus(), 0).unwrap();
        let heard: Vec<&str> = report.learned.iter().map(|(heard, _)| &**heard).collect();
        assert!(heard.contains(&"clawed code"));
        for ordinary in ["book", "there", "good", "could not"] {
            assert!(!heard.contains(&ordinary), "{ordinary} must not be learned");
        }

        let (off, on) = (&report.unchanged, &report.experiment);
        assert_eq!(report.no_saved_spellings.corrected, tally(0, 44));
        assert_eq!(report.no_saved_spellings.false_corrections, tally(0, 48));
        assert_eq!(off.corrected, tally(26, 44));
        assert_eq!(on.corrected, tally(35, 44));
        // The rule's price: hyphenated phrases that were meant as written.
        assert_eq!(off.false_corrections, tally(7, 48));
        assert_eq!(on.false_corrections, tally(12, 48));
        for arm in [&report.no_saved_spellings, off, on] {
            assert_eq!(arm.right_by_kind[&Kind::OrdinaryProse], tally(30, 30));
            assert_eq!(arm.right_by_kind[&Kind::Identifier], tally(6, 6));
            assert_eq!(arm.verbatim_changes, 0);
        }
        for case in &report.cases {
            assert!(
                case.unchanged == case.experiment || case.raw.contains('-'),
                "{} changed without a hyphen",
                case.id
            );
        }
    }

    #[test]
    fn corpus_with_real_user_data_or_leaked_training_is_refused() {
        let good = fs::read_to_string(corpus()).unwrap();
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("corpus.json");
        let refused = |text: String| {
            assert_ne!(text, good);
            fs::write(&path, text).unwrap();
            load(&path).err().expect("the corpus must be refused")
        };
        let real = good.replace(
            r#""containsRealUserData": false"#,
            r#""containsRealUserData": true"#,
        );
        assert!(refused(real).contains("real-user data"));
        let leaked = good.replace(
            "ask clawed code to explain the failing test",
            "please open clawed code before the review",
        );
        assert!(refused(leaked).contains("not held out"));
    }
}
