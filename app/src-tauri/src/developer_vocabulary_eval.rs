//! Developer vocabulary benchmark (`vocab-bench`).
//!
//! Replays recorded engine output for a synthetic developer corpus through the
//! production settings resolver and Smart Correction stage, then reports exact
//! terms, substitutions, and words that a setting broke. Scoring needs no
//! model or audio: the committed captures make every run reproducible.
//!
//! All inputs are synthetic. Nothing here reads history, settings, the
//! clipboard, or the microphone.

use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::fmt::Write as _;
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::correction::{levenshtein, CorrectionMatcher};
use crate::dictation_context::{resolve, ResolverInputs};
use crate::state::{
    AppProfile, AppState, DictationState, VocabularyEntry, VocabularyScope, WritingStyle,
};
use crate::transcript_transform::{
    transform_transcript, TranscriptContext, TranscriptSource, TranscriptStageConfig,
    TranscriptTransformResources,
};
use crate::MutexExt;

pub const VERSION: u32 = 1;
/// Lane whose input is the reference itself: any change is a regression.
pub const PERFECT_LANE: &str = "perfect-recognition";
const BENCH_BUNDLE_ID: &str = "bench.developer-vocabulary";
/// Hypothesis words one term or one ordinary word may align with.
const MAX_TERM_SPAN: usize = 5;
const MAX_WORD_SPAN: usize = 2;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Category {
    ProjectName,
    CodingTerm,
    NearHomophone,
    /// Ordinary English that resembles a developer term and must survive.
    Guard,
    /// Plain dictation with no trap and no developer term.
    Everyday,
}

impl Category {
    /// Ordinary English: nothing in the sentence should change.
    fn is_prose(self) -> bool {
        matches!(self, Self::Guard | Self::Everyday)
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Case {
    pub id: String,
    pub category: Category,
    pub reference: String,
    pub terms: Vec<String>,
    /// What the synthetic voice reads when the written form misleads it.
    #[serde(default)]
    spoken: Option<String>,
}

impl Case {
    pub fn spoken(&self) -> &str {
        self.spoken.as_deref().unwrap_or(&self.reference)
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Corpus {
    version: u32,
    pub user_vocabulary: Vec<String>,
    pub cases: Vec<Case>,
}

impl Corpus {
    pub fn parse(json: &str) -> Result<Self, String> {
        let corpus: Self =
            serde_json::from_str(json).map_err(|error| format!("invalid corpus: {error}"))?;
        if corpus.version != VERSION {
            return Err(format!("unsupported corpus version {}", corpus.version));
        }
        let mut ids = HashSet::new();
        for case in &corpus.cases {
            if !ids.insert(case.id.as_str()) {
                return Err(format!("duplicate case '{}'", case.id));
            }
            if case.terms.is_empty() != (case.category == Category::Everyday) {
                return Err(format!("case '{}' has the wrong terms", case.id));
            }
            let units = reference_units(&case.reference, &case.terms);
            for term in &case.terms {
                if !units.iter().any(|unit| unit.term && unit.text == *term) {
                    return Err(format!("case '{}' does not contain '{term}'", case.id));
                }
            }
        }
        Ok(corpus)
    }

    /// Everything that changes what an engine hears or prefers. Captures made
    /// for a different value are stale.
    pub fn speech_fingerprint(&self) -> String {
        let mut hash = Sha256::new();
        for case in &self.cases {
            hash.update(format!("{}\t{}\n", case.id, case.spoken()));
        }
        hash.update(self.user_vocabulary.join("\n"));
        hex(&hash.finalize())
    }

    pub fn decoder_vocabulary(&self) -> Vec<String> {
        crate::vocabulary_alias::decoder_terms(&vocabulary_entries(self), None, &[])
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Lane {
    pub model: String,
    pub voice: String,
    /// Recognized text per case without any vocabulary.
    pub plain: BTreeMap<String, String>,
    /// The same audio decoded with the user vocabulary, on engines that use it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub boosted: Option<BTreeMap<String, String>>,
}

impl Lane {
    fn id(&self) -> String {
        format!("{}/{}", self.model, self.voice)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Captures {
    pub version: u32,
    pub speech_fingerprint: String,
    /// Machine-neutral description of how the audio was made.
    pub source: String,
    pub lanes: Vec<Lane>,
}

impl Captures {
    pub fn parse(json: &str, corpus: &Corpus) -> Result<Self, String> {
        let captures: Self =
            serde_json::from_str(json).map_err(|error| format!("invalid captures: {error}"))?;
        if captures.version != VERSION {
            return Err(format!("unsupported captures version {}", captures.version));
        }
        if captures.speech_fingerprint != corpus.speech_fingerprint() {
            return Err("captures are stale: the spoken corpus changed; run `capture`".into());
        }
        let expected: BTreeSet<&str> = corpus.cases.iter().map(|case| case.id.as_str()).collect();
        let mut ids = HashSet::new();
        for lane in &captures.lanes {
            if !ids.insert(lane.id()) || lane.id() == PERFECT_LANE {
                return Err(format!("duplicate lane '{}'", lane.id()));
            }
            for texts in [Some(&lane.plain), lane.boosted.as_ref()]
                .into_iter()
                .flatten()
            {
                if texts.keys().map(String::as_str).collect::<BTreeSet<_>>() != expected {
                    return Err(format!("lane '{}' does not cover the corpus", lane.id()));
                }
            }
        }
        Ok(captures)
    }
}

/// Settings compared by the benchmark. Each one is resolved by production code.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Arm {
    /// Recognizer output without Smart Correction.
    Uncorrected,
    /// Shipped defaults: Smart Correction on, no vocabulary.
    Defaults,
    /// Code vocabulary on, in an app profile with the technical style.
    Technical,
    /// User vocabulary with sounds-like matching off.
    VocabularyExact,
    /// User vocabulary with sounds-like matching on (the default).
    Vocabulary,
    /// Code vocabulary plus user vocabulary in a technical app.
    TechnicalVocabulary,
}

impl Arm {
    pub const ALL: [Self; 6] = [
        Self::Uncorrected,
        Self::Defaults,
        Self::Technical,
        Self::VocabularyExact,
        Self::Vocabulary,
        Self::TechnicalVocabulary,
    ];

    pub fn label(self) -> &'static str {
        match self {
            Self::Uncorrected => "Uncorrected",
            Self::Defaults => "Defaults",
            Self::Technical => "Technical app",
            Self::VocabularyExact => "User vocabulary, exact only",
            Self::Vocabulary => "User vocabulary",
            Self::TechnicalVocabulary => "Technical app + user vocabulary",
        }
    }

    fn uses_vocabulary(self) -> bool {
        matches!(
            self,
            Self::VocabularyExact | Self::Vocabulary | Self::TechnicalVocabulary
        )
    }

    fn is_technical(self) -> bool {
        matches!(self, Self::Technical | Self::TechnicalVocabulary)
    }
}

fn vocabulary_entries(corpus: &Corpus) -> Vec<VocabularyEntry> {
    corpus
        .user_vocabulary
        .iter()
        .enumerate()
        .map(|(index, written)| VocabularyEntry {
            id: format!("bench-{index}"),
            written: written.clone(),
            aliases: Vec::new(),
            enabled: true,
            scope: VocabularyScope::Global,
        })
        .collect()
}

/// One arm's frozen production configuration.
struct Corrector {
    stages: TranscriptStageConfig,
    matcher: Option<Arc<CorrectionMatcher>>,
}

impl Corrector {
    fn new(arm: Arm, corpus: &Corpus) -> Self {
        let settings = DictationState {
            correction_enabled: arm != Arm::Uncorrected,
            correction_fuzzy: arm != Arm::VocabularyExact,
            code_vocab_enabled: arm.is_technical(),
            vocabulary_entries: if arm.uses_vocabulary() {
                vocabulary_entries(corpus)
            } else {
                Vec::new()
            },
            app_profiles: if arm.is_technical() {
                vec![AppProfile {
                    bundle_id: BENCH_BUNDLE_ID.to_string(),
                    label: "Benchmark editor".to_string(),
                    auto_paste_override: None,
                    cleanup_override: None,
                    cli_formatting_override: None,
                    smart_formatting_override: None,
                    writing_style: Some(WritingStyle::CodeTechnical),
                    ide_context_enabled: false,
                    ide_project_roots: Vec::new(),
                }]
            } else {
                Vec::new()
            },
            ..DictationState::default()
        };
        let app_state = AppState::default();
        crate::commands::recording::rebuild_correction_matcher(&app_state, &settings);
        let matcher = app_state
            .correction_matcher
            .lock_or_recover()
            .as_ref()
            .map(|matchers| matchers.select(Some(BENCH_BUNDLE_ID)));
        let context = resolve(ResolverInputs {
            bundle_id: Some(BENCH_BUNDLE_ID),
            global: &settings,
            prompt: None,
            correction_matcher: matcher,
            ide_context_index: None,
            vocabulary_version: 0,
        });
        // Isolate vocabulary: other stages have their own evaluations.
        let stages = TranscriptStageConfig {
            cleanup_enabled: false,
            homophone_context_enabled: false,
            smart_formatting_enabled: false,
            spoken_structure_policy: crate::spoken_structure::SpokenStructurePolicy::Off,
            spoken_numbers_enabled: false,
            ide_context_enabled: false,
            cli_command_enabled: false,
            ..context.transformations.stage_config()
        };
        Self {
            stages,
            matcher: context.transformations.correction_matcher,
        }
    }

    fn apply(&self, text: &str) -> Result<String, String> {
        let context = TranscriptContext {
            session_id: 0,
            source: TranscriptSource::Live,
            context_handle: None,
            cli_formatting_mode: crate::cli_command::CliFormattingMode::Disabled,
            stages: self.stages,
        };
        transform_transcript(
            text.to_string(),
            &context,
            TranscriptTransformResources {
                correction_matcher: self.matcher.clone(),
                ..TranscriptTransformResources::empty()
            },
        )
        .map(|output| output.text)
        .map_err(|error| error.to_string())
    }
}

// --- Alignment ---------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
struct Unit {
    text: String,
    term: bool,
}

fn split_words(text: &str) -> Vec<&str> {
    text.split_whitespace()
        .map(|word| {
            word.trim_matches(|c: char| matches!(c, '.' | ',' | '?' | '!' | ';' | ':' | '"'))
        })
        .filter(|word| !word.is_empty())
        .collect()
}

/// The reference as scored units: each multi-word term is one unit, and every
/// other word is its own.
fn reference_units(reference: &str, terms: &[String]) -> Vec<Unit> {
    let words = split_words(reference);
    let mut terms: Vec<Vec<&str>> = terms.iter().map(|term| split_words(term)).collect();
    terms.sort_by_key(|term| std::cmp::Reverse(term.len()));
    let mut units = Vec::new();
    let mut index = 0;
    while index < words.len() {
        let length = terms
            .iter()
            .find(|term| !term.is_empty() && words[index..].starts_with(term))
            .map(Vec::len);
        units.push(Unit {
            text: words[index..index + length.unwrap_or(1)].join(" "),
            term: length.is_some(),
        });
        index += length.unwrap_or(1);
    }
    units
}

fn squash(text: &str) -> String {
    text.chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

/// Assign each unit the hypothesis words it became. The total letter edit
/// distance is minimal, so `Tori` lines up with `Tauri` and `use effect` with
/// `useEffect` even when neighboring words are wrong too.
fn align(units: &[Unit], hypothesis: &str) -> Vec<String> {
    // Letter costs dominate; the small terms only break ties.
    const LETTER: usize = 16;
    // Absorbing an unrelated word must lose to inserting it, or a correct word
    // beside an insertion would count as wrong.
    const INSERTED_WORD: usize = 3;
    const ABSORBED_WORD: usize = 4;
    #[derive(Clone, Copy)]
    enum Step {
        Insert,
        Unit(usize),
    }
    let words = split_words(hypothesis);
    let squashed: Vec<String> = words.iter().map(|word| squash(word)).collect();
    let (rows, cols) = (units.len(), words.len());
    let mut cost = vec![vec![usize::MAX; cols + 1]; rows + 1];
    let mut step = vec![vec![Step::Insert; cols + 1]; rows + 1];
    cost[0][0] = 0;
    for row in 0..=rows {
        for col in 0..=cols {
            if col > 0 && cost[row][col - 1] != usize::MAX {
                let next =
                    cost[row][col - 1] + squashed[col - 1].chars().count() * LETTER + INSERTED_WORD;
                if next < cost[row][col] {
                    cost[row][col] = next;
                    step[row][col] = Step::Insert;
                }
            }
            if row == 0 {
                continue;
            }
            let unit = &units[row - 1];
            let target = squash(&unit.text);
            let max_span = if unit.term {
                MAX_TERM_SPAN
            } else {
                MAX_WORD_SPAN
            };
            for span in 0..=max_span.min(col) {
                let before = cost[row - 1][col - span];
                if before == usize::MAX {
                    continue;
                }
                let heard = squashed[col - span..col].concat();
                let next = before
                    + levenshtein(&target, &heard) * LETTER
                    + span.saturating_sub(1) * ABSORBED_WORD;
                if next < cost[row][col] {
                    cost[row][col] = next;
                    step[row][col] = Step::Unit(span);
                }
            }
        }
    }
    let mut spans = vec![String::new(); rows];
    let (mut row, mut col) = (rows, cols);
    while row > 0 || col > 0 {
        match step[row][col] {
            Step::Insert => col -= 1,
            Step::Unit(span) => {
                row -= 1;
                spans[row] = words[col - span..col].join(" ");
                col -= span;
            }
        }
    }
    spans
}

// --- Scoring -----------------------------------------------------------------

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TermCounts {
    pub expected: usize,
    /// Written exactly as intended, including case and punctuation.
    pub exact: usize,
    /// Right letters, wrong case, spacing, or punctuation.
    pub format_only: usize,
    /// Different words.
    pub substituted: usize,
    pub missing: usize,
}

impl TermCounts {
    fn record(&mut self, expected: &str, actual: &str) {
        self.expected += 1;
        if actual == expected {
            self.exact += 1;
        } else if actual.is_empty() {
            self.missing += 1;
        } else if squash(actual) == squash(expected) {
            self.format_only += 1;
        } else {
            self.substituted += 1;
        }
    }

    fn add(&mut self, other: Self) {
        self.expected += other.expected;
        self.exact += other.exact;
        self.format_only += other.format_only;
        self.substituted += other.substituted;
        self.missing += other.missing;
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Cause {
    /// The engine heard the word differently once it was given the vocabulary.
    Decoder,
    Correction,
}

/// A word that was right without the setting and wrong with it.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BrokenWord {
    pub lane: String,
    pub case: String,
    pub expected: String,
    pub actual: String,
    pub cause: Cause,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LaneScore {
    pub lane: String,
    pub terms: BTreeMap<Category, TermCounts>,
    pub sentences: usize,
    /// Sentences whose every word is exact.
    pub exact_sentences: usize,
    /// Words that were wrong without the setting and right with it.
    pub fixed_words: usize,
    /// Words that were right without the setting: the ones it could break.
    pub words_at_risk: usize,
    /// The same two counts for ordinary-English sentences only.
    pub prose_words_at_risk: usize,
    pub prose_broken_words: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Substitution {
    pub term: String,
    pub actual: String,
    pub count: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArmReport {
    pub arm: Arm,
    pub lanes: Vec<LaneScore>,
    pub broken: Vec<BrokenWord>,
    /// Every inexact non-guard term in recognized speech, most frequent first.
    pub substitutions: Vec<Substitution>,
    /// Final text by lane and sentence.
    pub outputs: BTreeMap<String, BTreeMap<String, String>>,
}

/// One engine's recognized speech, over every voice.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Totals {
    pub fixed: usize,
    pub broken: usize,
    pub at_risk: usize,
    pub prose_broken: usize,
    pub prose_at_risk: usize,
}

impl ArmReport {
    /// Totals for recognized speech, for one engine or for all of them.
    pub fn totals(&self, engine: Option<&str>) -> Totals {
        let mut total = Totals::default();
        for lane in self
            .recognized()
            .filter(|lane| engine.is_none_or(|engine| engine_of(&lane.lane) == engine))
        {
            total.fixed += lane.fixed_words;
            total.at_risk += lane.words_at_risk;
            total.prose_at_risk += lane.prose_words_at_risk;
            total.prose_broken += lane.prose_broken_words;
            total.broken += self
                .broken
                .iter()
                .filter(|word| word.lane == lane.lane)
                .count();
        }
        total
    }

    fn recognized(&self) -> impl Iterator<Item = &LaneScore> {
        self.lanes.iter().filter(|lane| lane.lane != PERFECT_LANE)
    }

    pub fn terms(&self, category: Category) -> TermCounts {
        let mut total = TermCounts::default();
        for lane in self.recognized() {
            total.add(lane.terms.get(&category).copied().unwrap_or_default());
        }
        total
    }

    /// Project names, coding terms, and near-homophones in recognized speech.
    pub fn developer_terms(&self) -> TermCounts {
        let mut total = TermCounts::default();
        for category in [
            Category::ProjectName,
            Category::CodingTerm,
            Category::NearHomophone,
        ] {
            total.add(self.terms(category));
        }
        total
    }

    fn broken_in(&self, perfect: bool) -> usize {
        self.broken
            .iter()
            .filter(|word| (word.lane == PERFECT_LANE) == perfect)
            .count()
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub version: u32,
    pub speech_fingerprint: String,
    pub cases: usize,
    pub arms: Vec<ArmReport>,
}

fn engine_of(lane: &str) -> &str {
    lane.split('/').next().unwrap_or(lane)
}

struct LaneInput<'a> {
    id: String,
    plain: Vec<&'a str>,
    boosted: Option<Vec<&'a str>>,
}

pub fn run(corpus: &Corpus, captures: &Captures) -> Result<Report, String> {
    let in_corpus_order = |texts: &'_ BTreeMap<String, String>| -> Vec<String> {
        corpus
            .cases
            .iter()
            .map(|case| texts[&case.id].clone())
            .collect()
    };
    let owned: Vec<(String, Vec<String>, Option<Vec<String>>)> = captures
        .lanes
        .iter()
        .map(|lane| {
            (
                lane.id(),
                in_corpus_order(&lane.plain),
                lane.boosted.as_ref().map(in_corpus_order),
            )
        })
        .collect();
    let mut lanes = vec![LaneInput {
        id: PERFECT_LANE.to_string(),
        plain: corpus
            .cases
            .iter()
            .map(|case| case.reference.as_str())
            .collect(),
        boosted: None,
    }];
    lanes.extend(owned.iter().map(|(id, plain, boosted)| {
        LaneInput {
            id: id.clone(),
            plain: plain.iter().map(String::as_str).collect(),
            boosted: boosted
                .as_ref()
                .map(|texts| texts.iter().map(String::as_str).collect()),
        }
    }));

    let arms = Arm::ALL
        .into_iter()
        .map(|arm| run_arm(arm, corpus, &lanes))
        .collect::<Result<_, _>>()?;
    Ok(Report {
        version: VERSION,
        speech_fingerprint: corpus.speech_fingerprint(),
        cases: corpus.cases.len(),
        arms,
    })
}

fn run_arm(arm: Arm, corpus: &Corpus, lanes: &[LaneInput<'_>]) -> Result<ArmReport, String> {
    let corrector = Corrector::new(arm, corpus);
    let mut broken = Vec::new();
    let mut substitutions: BTreeMap<(String, String), usize> = BTreeMap::new();
    let mut scores = Vec::new();
    let mut outputs = BTreeMap::new();
    for lane in lanes {
        let inputs = match &lane.boosted {
            Some(boosted) if arm.uses_vocabulary() => boosted,
            _ => &lane.plain,
        };
        let mut score = LaneScore {
            lane: lane.id.clone(),
            terms: BTreeMap::new(),
            sentences: corpus.cases.len(),
            exact_sentences: 0,
            fixed_words: 0,
            words_at_risk: 0,
            prose_words_at_risk: 0,
            prose_broken_words: 0,
        };
        let mut texts = BTreeMap::new();
        for (index, case) in corpus.cases.iter().enumerate() {
            let units = reference_units(&case.reference, &case.terms);
            let output = corrector.apply(inputs[index])?;
            let before = align(&units, lane.plain[index]);
            let decoded = align(&units, inputs[index]);
            let after = align(&units, &output);
            if split_words(&output) == split_words(&case.reference) {
                score.exact_sentences += 1;
            }
            for (position, unit) in units.iter().enumerate() {
                let actual = &after[position];
                let is_right = *actual == unit.text;
                if before[position] == unit.text {
                    let prose = usize::from(case.category.is_prose());
                    score.words_at_risk += 1;
                    score.prose_words_at_risk += prose;
                    if !is_right {
                        score.prose_broken_words += prose;
                        broken.push(BrokenWord {
                            lane: lane.id.clone(),
                            case: case.id.clone(),
                            expected: unit.text.clone(),
                            actual: actual.clone(),
                            cause: if decoded[position] == unit.text {
                                Cause::Correction
                            } else {
                                Cause::Decoder
                            },
                        });
                    }
                } else if is_right {
                    score.fixed_words += 1;
                }
                if unit.term {
                    score
                        .terms
                        .entry(case.category)
                        .or_default()
                        .record(&unit.text, actual);
                    if !is_right && lane.id != PERFECT_LANE && !case.category.is_prose() {
                        *substitutions
                            .entry((unit.text.clone(), actual.clone()))
                            .or_default() += 1;
                    }
                }
            }
            texts.insert(case.id.clone(), output);
        }
        outputs.insert(lane.id.clone(), texts);
        scores.push(score);
    }
    let mut substitutions: Vec<Substitution> = substitutions
        .into_iter()
        .map(|((term, actual), count)| Substitution {
            term,
            actual,
            count,
        })
        .collect();
    substitutions.sort_by_key(|substitution| std::cmp::Reverse(substitution.count));
    Ok(ArmReport {
        arm,
        lanes: scores,
        broken,
        substitutions,
        outputs,
    })
}

/// Correction time per dictation for one setting, in microseconds.
#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Cost {
    pub arm: Arm,
    pub p50_us: f64,
    pub p95_us: f64,
    pub max_us: f64,
    /// Building the matcher, which happens when settings change.
    pub build_us: f64,
}

/// Time the transform for every recorded sentence, best of `rounds` each, so
/// that other work on the machine does not count.
pub fn measure(corpus: &Corpus, captures: &Captures, rounds: usize) -> Result<Vec<Cost>, String> {
    use std::time::Instant;
    let mut costs = Vec::new();
    for arm in Arm::ALL {
        let mut build_us = f64::MAX;
        for _ in 0..5 {
            let started = Instant::now();
            let _ = Corrector::new(arm, corpus);
            build_us = build_us.min(started.elapsed().as_secs_f64() * 1e6);
        }
        let corrector = Corrector::new(arm, corpus);
        let mut times = Vec::new();
        for text in captures.lanes.iter().flat_map(|lane| lane.plain.values()) {
            let mut best = f64::MAX;
            for _ in 0..rounds.max(1) {
                let started = Instant::now();
                std::hint::black_box(corrector.apply(text)?);
                best = best.min(started.elapsed().as_secs_f64() * 1e6);
            }
            times.push(best);
        }
        times.sort_by(f64::total_cmp);
        let at = |share: usize| {
            times
                .get(times.len().saturating_sub(1) * share / 100)
                .copied()
                .unwrap_or_default()
        };
        costs.push(Cost {
            arm,
            p50_us: at(50),
            p95_us: at(95),
            max_us: at(100),
            build_us,
        });
    }
    Ok(costs)
}

// --- Baseline ----------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct BaselineArm {
    arm: Arm,
    /// Exact terms per lane and category.
    exact: BTreeMap<String, BTreeMap<Category, usize>>,
    broken: Vec<BrokenWord>,
}

/// Accepted results. A run may improve on them but never fall below.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Baseline {
    version: u32,
    inputs_sha256: String,
    arms: Vec<BaselineArm>,
}

/// Identifies the exact corpus and captures a baseline was made from.
pub fn inputs_sha256(corpus_json: &str, captures_json: &str) -> String {
    let mut hash = Sha256::new();
    hash.update(corpus_json);
    hash.update([0]);
    hash.update(captures_json);
    hex(&hash.finalize())
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().fold(String::new(), |mut text, byte| {
        let _ = write!(text, "{byte:02x}");
        text
    })
}

impl Baseline {
    pub fn parse(json: &str) -> Result<Self, String> {
        serde_json::from_str(json).map_err(|error| format!("invalid baseline: {error}"))
    }

    pub fn from_report(report: &Report, inputs_sha256: String) -> Self {
        Self {
            version: VERSION,
            inputs_sha256,
            arms: report
                .arms
                .iter()
                .map(|arm| BaselineArm {
                    arm: arm.arm,
                    exact: exact_terms(arm),
                    broken: arm.broken.clone(),
                })
                .collect(),
        }
    }

    /// Every way `report` is worse than this baseline. Empty means it passes.
    pub fn regressions(&self, report: &Report, inputs_sha256: &str) -> Vec<String> {
        if self.version != VERSION || self.inputs_sha256 != inputs_sha256 {
            return vec![
                "the corpus or captures changed; review the report, then rerun with \
                 --write-baseline"
                    .to_string(),
            ];
        }
        let mut problems = Vec::new();
        for arm in &report.arms {
            let Some(accepted) = self.arms.iter().find(|accepted| accepted.arm == arm.arm) else {
                problems.push(format!("{}: not in the baseline", arm.arm.label()));
                continue;
            };
            let exact = exact_terms(arm);
            for (lane, categories) in &accepted.exact {
                for (category, &floor) in categories {
                    let now = exact
                        .get(lane)
                        .and_then(|categories| categories.get(category))
                        .copied()
                        .unwrap_or(0);
                    if now < floor {
                        problems.push(format!(
                            "{} / {lane}: exact {category:?} terms fell from {floor} to {now}",
                            arm.arm.label()
                        ));
                    }
                }
            }
            // Compare the word, not what it became: a known break that
            // changes shape is not a new one.
            let known: HashSet<_> = accepted.broken.iter().map(broken_key).collect();
            for word in &arm.broken {
                if !known.contains(&broken_key(word)) {
                    problems.push(format!(
                        "{} / {} / {}: '{}' became '{}'",
                        arm.arm.label(),
                        word.lane,
                        word.case,
                        word.expected,
                        word.actual
                    ));
                }
            }
        }
        problems
    }
}

fn broken_key(word: &BrokenWord) -> (&str, &str, &str) {
    (&word.lane, &word.case, &word.expected)
}

fn exact_terms(arm: &ArmReport) -> BTreeMap<String, BTreeMap<Category, usize>> {
    arm.lanes
        .iter()
        .map(|lane| {
            let exact = lane
                .terms
                .iter()
                .map(|(category, counts)| (*category, counts.exact))
                .collect();
            (lane.lane.clone(), exact)
        })
        .collect()
}

// --- Markdown ----------------------------------------------------------------

fn share(part: usize, whole: usize) -> String {
    if whole == 0 {
        return "n/a".to_string();
    }
    format!(
        "{part}/{whole} ({:.1}%)",
        part as f64 * 100.0 / whole as f64
    )
}

pub fn render_markdown(report: &Report) -> String {
    let mut out = String::from("# Developer vocabulary benchmark\n\n");
    let lanes: Vec<&str> = report.arms[0]
        .recognized()
        .map(|lane| lane.lane.as_str())
        .collect();
    let _ = writeln!(
        out,
        "{} sentences, {} recorded lanes: {}.\n",
        report.cases,
        lanes.len(),
        lanes.join(", ")
    );

    out.push_str("## Exact terms in recognized speech\n\n");
    out.push_str("| Setting | Project names | Coding terms | Near-homophones | All terms |\n");
    out.push_str("| --- | ---: | ---: | ---: | ---: |\n");
    for arm in &report.arms {
        let cell = |counts: TermCounts| share(counts.exact, counts.expected);
        let _ = writeln!(
            out,
            "| {} | {} | {} | {} | {} |",
            arm.arm.label(),
            cell(arm.terms(Category::ProjectName)),
            cell(arm.terms(Category::CodingTerm)),
            cell(arm.terms(Category::NearHomophone)),
            cell(arm.developer_terms())
        );
    }

    out.push_str("\n## How the other terms went wrong\n\n");
    out.push_str("| Setting | Format only | Substituted | Missing |\n");
    out.push_str("| --- | ---: | ---: | ---: |\n");
    for arm in &report.arms {
        let counts = arm.developer_terms();
        let _ = writeln!(
            out,
            "| {} | {} | {} | {} |",
            arm.arm.label(),
            counts.format_only,
            counts.substituted,
            counts.missing
        );
    }

    out.push_str("\n## Regression risk\n\n");
    out.push_str(
        "\"Broken\" words were right without the setting and wrong with it. The last column \
         feeds in perfect text, where every change is a mistake.\n\n",
    );
    out.push_str(
        "| Setting | Words fixed | Words broken | Guard terms kept | Broken in perfect text |\n",
    );
    out.push_str("| --- | ---: | ---: | ---: | ---: |\n");
    for arm in &report.arms {
        let fixed: usize = arm.recognized().map(|lane| lane.fixed_words).sum();
        let at_risk: usize = arm.recognized().map(|lane| lane.words_at_risk).sum();
        let guards = arm.terms(Category::Guard);
        let _ = writeln!(
            out,
            "| {} | {fixed} | {} | {} | {} |",
            arm.arm.label(),
            share(arm.broken_in(false), at_risk),
            share(guards.exact, guards.expected),
            arm.broken_in(true)
        );
    }

    out.push_str("\n## By engine\n\n");
    out.push_str("| Engine | Setting | Words fixed | Words broken | Broken in ordinary prose |\n");
    out.push_str("| --- | --- | ---: | ---: | ---: |\n");
    let engines: BTreeSet<&str> = lanes.iter().map(|lane| engine_of(lane)).collect();
    for engine in engines {
        for arm in &report.arms {
            let total = arm.totals(Some(engine));
            let _ = writeln!(
                out,
                "| {engine} | {} | {} | {} | {} |",
                arm.arm.label(),
                total.fixed,
                share(total.broken, total.at_risk),
                share(total.prose_broken, total.prose_at_risk)
            );
        }
    }

    out.push_str("\n## Broken words\n\n");
    type BrokenRow<'a> = (&'a str, &'a str, &'a str, Cause);
    let mut broken: BTreeMap<BrokenRow, (BTreeSet<Arm>, BTreeSet<&str>)> = BTreeMap::new();
    for arm in &report.arms {
        for word in &arm.broken {
            let row = broken
                .entry((&word.case, &word.expected, &word.actual, word.cause))
                .or_default();
            row.0.insert(arm.arm);
            row.1.insert(&word.lane);
        }
    }
    if broken.is_empty() {
        out.push_str("None.\n");
    } else {
        out.push_str("| Sentence | Expected | Became | Cause | Settings | Lanes |\n");
        out.push_str("| --- | --- | --- | --- | --- | ---: |\n");
        for ((case, expected, actual, cause), (arms, lanes)) in broken {
            let arms: Vec<&str> = arms.into_iter().map(Arm::label).collect();
            let _ = writeln!(
                out,
                "| {case} | {expected} | {} | {cause:?} | {} | {} |",
                shown(actual),
                arms.join("; "),
                lanes.len()
            );
        }
    }

    for arm in [Arm::Uncorrected, Arm::TechnicalVocabulary] {
        let Some(arm) = report.arms.iter().find(|candidate| candidate.arm == arm) else {
            continue;
        };
        let _ = writeln!(out, "\n## Inexact terms: {}\n", arm.arm.label());
        out.push_str("| Term | Became | Count |\n| --- | --- | ---: |\n");
        for substitution in &arm.substitutions {
            let _ = writeln!(
                out,
                "| {} | {} | {} |",
                substitution.term,
                shown(&substitution.actual),
                substitution.count
            );
        }
    }
    out
}

fn shown(actual: &str) -> &str {
    if actual.is_empty() {
        "(missing)"
    } else {
        actual
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const CORPUS: &str = include_str!("../../../bench/developer-vocabulary.json");
    const CAPTURES: &str = include_str!("../../../bench/developer-vocabulary-captures.json");
    const HELD_OUT: &str = include_str!("../../../bench/developer-vocabulary-heldout.json");
    const HELD_OUT_CAPTURES: &str =
        include_str!("../../../bench/developer-vocabulary-heldout-captures.json");
    const BASELINE: &str = include_str!("../../../bench/developer-vocabulary-baseline.json");

    fn spans(reference: &str, terms: &[&str], hypothesis: &str) -> Vec<String> {
        let terms: Vec<String> = terms.iter().map(ToString::to_string).collect();
        align(&reference_units(reference, &terms), hypothesis)
    }

    fn corpus(cases: &str, vocabulary: &str) -> Corpus {
        Corpus::parse(&format!(
            r#"{{"version":1,"userVocabulary":{vocabulary},"cases":{cases}}}"#
        ))
        .unwrap()
    }

    fn captures(corpus: &Corpus, plain: &[(&str, &str)], boosted: &[(&str, &str)]) -> Captures {
        let texts = |pairs: &[(&str, &str)]| -> BTreeMap<String, String> {
            pairs
                .iter()
                .map(|(id, text)| (id.to_string(), text.to_string()))
                .collect()
        };
        Captures {
            version: VERSION,
            speech_fingerprint: corpus.speech_fingerprint(),
            source: "test".to_string(),
            lanes: vec![Lane {
                model: "engine".to_string(),
                voice: "voice".to_string(),
                plain: texts(plain),
                boosted: (!boosted.is_empty()).then(|| texts(boosted)),
            }],
        }
    }

    fn arm(report: &Report, arm: Arm) -> &ArmReport {
        report.arms.iter().find(|found| found.arm == arm).unwrap()
    }

    /// The gate: vocabulary changes may not lose exact terms or break new words.
    #[test]
    fn committed_captures_do_not_regress_from_the_baseline() {
        let corpus = Corpus::parse(CORPUS).unwrap();
        let captures = Captures::parse(CAPTURES, &corpus).unwrap();
        let report = run(&corpus, &captures).unwrap();
        let problems = Baseline::parse(BASELINE)
            .unwrap()
            .regressions(&report, &inputs_sha256(CORPUS, CAPTURES));
        assert!(
            problems.is_empty(),
            "developer vocabulary regressed (see bench/README.md):\n{}",
            problems.join("\n")
        );
        assert!(arm(&report, Arm::Uncorrected).broken.is_empty());
    }

    #[test]
    fn held_out_captures_are_current_and_prose_is_counted_apart() {
        let corpus = Corpus::parse(HELD_OUT).unwrap();
        let captures = Captures::parse(HELD_OUT_CAPTURES, &corpus).unwrap();
        assert!(corpus
            .cases
            .iter()
            .any(|case| case.category == Category::Everyday && case.terms.is_empty()));
        let report = run(&corpus, &captures).unwrap();
        let strongest = arm(&report, Arm::TechnicalVocabulary);
        let all = strongest.totals(None);
        assert!(0 < all.prose_broken && all.prose_broken <= all.broken);
        assert!(all.prose_at_risk < all.at_risk);
        let engines: BTreeSet<&str> = strongest
            .recognized()
            .map(|lane| engine_of(&lane.lane))
            .collect();
        assert_eq!(
            engines
                .iter()
                .map(|engine| strongest.totals(Some(engine)).broken)
                .sum::<usize>(),
            all.broken
        );
        assert_eq!(arm(&report, Arm::Uncorrected).totals(None).broken, 0);
    }

    #[test]
    fn alignment_follows_split_joined_misheard_and_missing_terms() {
        assert_eq!(
            spans(
                "Move it into useEffect.",
                &["useEffect"],
                "Move it into use effect."
            ),
            ["Move", "it", "into", "use effect"]
        );
        assert_eq!(
            spans(
                "The Tauri window opens.",
                &["Tauri"],
                "The tow ree windows open."
            ),
            ["The", "tow ree", "windows", "open"]
        );
        assert_eq!(
            spans(
                "Ask Claude Code now.",
                &["Claude Code"],
                "Ask ClaudeCode now."
            ),
            ["Ask", "ClaudeCode", "now"]
        );
        assert_eq!(
            spans("Install it with Bun.", &["Bun"], "Install it with."),
            ["Install", "it", "with", ""]
        );
        assert_eq!(
            spans("Install it.", &[], "Well, install it."),
            ["install", "it"]
        );
        assert_eq!(
            spans("Try Tauri today.", &["Tauri"], "Try the Tauri today."),
            ["Try", "Tauri", "today"]
        );
    }

    #[test]
    fn terms_are_exact_format_only_substituted_or_missing() {
        let mut counts = TermCounts::default();
        for actual in ["GitHub", "git hub", "Get Up", ""] {
            counts.record("GitHub", actual);
        }
        assert_eq!(
            counts,
            TermCounts {
                expected: 4,
                exact: 1,
                format_only: 1,
                substituted: 1,
                missing: 1
            }
        );
    }

    #[test]
    fn a_setting_is_charged_for_words_it_breaks_and_credited_for_words_it_fixes() {
        let corpus = corpus(
            r#"[
                {"id":"target","category":"codingTerm","reference":"Pass the retryPolicy along.","terms":["retryPolicy"]},
                {"id":"guard","category":"guard","reference":"The retry policy is strict.","terms":["retry policy"]}
            ]"#,
            r#"["retryPolicy"]"#,
        );
        let texts = [
            ("target", "Pass the retry policy along."),
            ("guard", "The retry policy is strict."),
        ];
        let report = run(&corpus, &captures(&corpus, &texts, &[])).unwrap();

        let defaults = arm(&report, Arm::Defaults);
        assert_eq!(defaults.developer_terms().format_only, 1);
        assert!(defaults.broken.is_empty());

        let vocabulary = arm(&report, Arm::Vocabulary);
        assert_eq!(vocabulary.developer_terms().exact, 1);
        assert_eq!(vocabulary.lanes[1].fixed_words, 1);
        assert_eq!(vocabulary.terms(Category::Guard).exact, 0);
        assert_eq!(
            vocabulary
                .broken
                .iter()
                .map(|word| word.lane.as_str())
                .collect::<Vec<_>>(),
            [PERFECT_LANE, "engine/voice"]
        );
        assert!(vocabulary
            .broken
            .iter()
            .all(|word| word.cause == Cause::Correction && word.actual == "retryPolicy"));
    }

    #[test]
    fn vocabulary_settings_use_the_boosted_decode_and_name_it_as_the_cause() {
        let corpus = corpus(
            r#"[{"id":"guard","category":"guard","reference":"A warm bun.","terms":["bun"]}]"#,
            r#"["Bunny"]"#,
        );
        let captures = captures(
            &corpus,
            &[("guard", "A warm bun.")],
            &[("guard", "A warm Bunny.")],
        );
        let report = run(&corpus, &captures).unwrap();
        assert!(arm(&report, Arm::Technical).broken.is_empty());
        let broken = &arm(&report, Arm::VocabularyExact).broken;
        assert_eq!(broken.len(), 1);
        assert_eq!(broken[0].cause, Cause::Decoder);
    }

    #[test]
    fn baseline_rejects_lost_terms_new_breaks_and_changed_inputs_only() {
        let corpus = Corpus::parse(CORPUS).unwrap();
        let captures = Captures::parse(CAPTURES, &corpus).unwrap();
        let report = run(&corpus, &captures).unwrap();
        let baseline = Baseline::from_report(&report, "inputs".to_string());
        assert!(baseline.regressions(&report, "inputs").is_empty());
        assert_eq!(baseline.regressions(&report, "other").len(), 1);

        let mut better = report.clone();
        for arm in &mut better.arms {
            arm.broken.clear();
        }
        assert!(baseline.regressions(&better, "inputs").is_empty());

        let mut worse = report;
        let defaults = &mut worse.arms[1];
        let lane = defaults.lanes[1].lane.clone();
        defaults.lanes[1]
            .terms
            .get_mut(&Category::ProjectName)
            .unwrap()
            .exact -= 1;
        defaults.broken.push(BrokenWord {
            lane,
            case: "guard-plain".to_string(),
            expected: "notes".to_string(),
            actual: "Notes".to_string(),
            cause: Cause::Correction,
        });
        assert_eq!(baseline.regressions(&worse, "inputs").len(), 2);
    }

    #[test]
    fn stale_or_partial_captures_and_unknown_terms_are_rejected() {
        let corpus = Corpus::parse(CORPUS).unwrap();
        let mut stale = Captures::parse(CAPTURES, &corpus).unwrap();
        stale.lanes[0].plain.pop_first();
        let partial = serde_json::to_string(&stale).unwrap();
        assert!(Captures::parse(&partial, &corpus)
            .unwrap_err()
            .contains("does not cover"));
        stale.speech_fingerprint = "old".to_string();
        let stale = serde_json::to_string(&stale).unwrap();
        assert!(Captures::parse(&stale, &corpus)
            .unwrap_err()
            .contains("stale"));
        assert!(Corpus::parse(
            r#"{"version":1,"userVocabulary":[],"cases":[{"id":"a","category":"guard","reference":"One.","terms":["Two"]}]}"#
        )
        .is_err());
    }
}
