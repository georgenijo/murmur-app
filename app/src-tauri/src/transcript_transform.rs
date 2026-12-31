//! Ordered, backend-neutral transcript transformations.
//!
//! ASR backends produce text; this module applies the deterministic text stages
//! that follow recognition. Delivery concerns (file persistence, clipboard,
//! paste, history, and stats) deliberately remain outside this module.

use std::fmt;
use std::ops::Range;
use std::sync::{Arc, Mutex};
use std::time::Instant;

use crate::cleanup::CleanupOptions;
use crate::cli_command::{canonicalize_cli, is_cli_utterance, CliFormattingMode, CliLexicon};
use crate::correction::CorrectionMatcher;
use crate::ide_context::IdeContextIndex;
use crate::MutexExt;

pub(crate) const CLEANUP_STAGE: &str = "cleanup";
pub(crate) const SMART_CORRECTION_STAGE: &str = "smart_correction";
pub(crate) const HOMOPHONE_CONTEXT_STAGE: &str = "homophone_context";
pub(crate) const SMART_FORMATTING_STAGE: &str = "smart_formatting";
pub(crate) const SPOKEN_STRUCTURE_STAGE: &str = "spoken_structure";
pub(crate) const SPOKEN_NUMBERS_STAGE: &str = "spoken_numbers";
pub(crate) const IDE_CONTEXT_STAGE: &str = "ide_context";
pub(crate) const CLI_COMMAND_STAGE: &str = "cli_command";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum TranscriptSource {
    Live,
    File,
}

impl TranscriptSource {
    fn as_str(self) -> &'static str {
        match self {
            Self::Live => "live",
            Self::File => "file",
        }
    }
}

/// Privacy-safe switches that select which stages run for one transcript.
///
/// Correction vocabulary is intentionally not stored here because its values
/// can contain user-authored text. Those resources are captured by their typed
/// stage implementations and are never logged.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct TranscriptStageConfig {
    pub cleanup_enabled: bool,
    pub cleanup_remove_filler: bool,
    pub cleanup_capitalize: bool,
    pub smart_correction_enabled: bool,
    /// Optional on-device homophone context tier of Smart Correction.
    pub homophone_context_enabled: bool,
    pub smart_formatting_enabled: bool,
    pub spoken_structure_policy: crate::spoken_structure::SpokenStructurePolicy,
    pub spoken_numbers_enabled: bool,
    pub ide_context_enabled: bool,
    pub cli_command_enabled: bool,
    /// Frozen Mode/writing-style register. Content-free, so it may gate
    /// stage rules without widening what stage telemetry can observe.
    pub text_register: crate::state::TextRegister,
}

impl TranscriptStageConfig {
    /// Number rendering for this pass. Local project context is an explicit
    /// code signal, so it selects the technical policy in any register.
    pub(crate) fn number_policy(&self) -> crate::spoken_numbers::NumberPolicy {
        if self.text_register.is_technical() || self.ide_context_enabled {
            crate::spoken_numbers::NumberPolicy::Technical
        } else {
            crate::spoken_numbers::NumberPolicy::Prose
        }
    }

    pub(crate) fn correction_context(&self) -> crate::correction::CorrectionContext {
        crate::correction::CorrectionContext {
            register: self.text_register,
            project_context: self.ide_context_enabled,
        }
    }

    pub(crate) fn verbatim() -> Self {
        Self {
            cleanup_enabled: false,
            cleanup_remove_filler: false,
            cleanup_capitalize: false,
            smart_correction_enabled: false,
            homophone_context_enabled: false,
            smart_formatting_enabled: false,
            spoken_structure_policy: crate::spoken_structure::SpokenStructurePolicy::Off,
            spoken_numbers_enabled: false,
            ide_context_enabled: false,
            cli_command_enabled: false,
            text_register: crate::state::TextRegister::Verbatim,
        }
    }
}

/// Immutable privacy-safe metadata and stage selection for one transformation
/// pass. User-configured model/language values and transcript resources are not
/// carried here because stage telemetry must not log settings values.
///
/// `context_handle` is deliberately opaque. Issue #245 can populate it with a
/// resolved per-app snapshot identifier without this module knowing how app
/// profiles are selected or resolved.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct TranscriptContext {
    pub session_id: u64,
    pub source: TranscriptSource,
    pub context_handle: Option<String>,
    pub cli_formatting_mode: CliFormattingMode,
    pub stages: TranscriptStageConfig,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum StageFailurePolicy {
    Required,
    OptionalFallback,
}

impl StageFailurePolicy {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Required => "required",
            Self::OptionalFallback => "optional_fallback",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum StageOutcome {
    Applied,
    Skipped,
    Fallback,
    Failed,
}

impl StageOutcome {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Applied => "applied",
            Self::Skipped => "skipped",
            Self::Fallback => "fallback",
            Self::Failed => "failed",
        }
    }

    fn code(self) -> u64 {
        match self {
            Self::Applied => 1,
            Self::Skipped => 2,
            Self::Fallback => 3,
            Self::Failed => 4,
        }
    }
}

/// Privacy-safe execution metadata. It never carries transcript text, custom
/// replacement values, correction vocabulary, or stage error details.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct StageReport {
    pub stage: &'static str,
    pub duration_us: u64,
    pub changed: bool,
    pub outcome: StageOutcome,
    pub failure_policy: StageFailurePolicy,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct StageError {
    code: &'static str,
}

impl StageError {
    fn new(code: &'static str) -> Self {
        Self { code }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct TranscriptPipelineError {
    pub stage: &'static str,
    pub code: &'static str,
}

impl fmt::Display for TranscriptPipelineError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "required transcript stage '{}' failed ({})",
            self.stage, self.code
        )
    }
}

impl std::error::Error for TranscriptPipelineError {}

/// Internal typed composition seam. This is not a public or third-party plugin
/// API; the application owns every stage and its ordering.
trait TranscriptTransform: Send + Sync {
    fn name(&self) -> &'static str;
    fn failure_policy(&self) -> StageFailurePolicy;
    fn enabled(&self, context: &TranscriptContext) -> bool;
    fn transform(&self, text: &str, context: &TranscriptContext) -> Result<String, StageError>;
}

pub(crate) struct TranscriptPipelineOutput {
    /// Original ASR text retained only for the lifetime of this pipeline result.
    /// It is never serialized, persisted, or logged.
    pub original_text: String,
    pub text: String,
    pub stages: Vec<StageReport>,
}

/// Evaluation-only observation seam. Production callers use
/// [`transform_transcript`], which installs no observer. Implementations must
/// keep observed text in memory and must never log it.
pub(crate) trait StageTextObserver {
    fn observe(&mut self, report: &StageReport, text: &str);
}

impl TranscriptPipelineOutput {
    pub(crate) fn was_changed(&self) -> bool {
        self.original_text != self.text
    }

    pub(crate) fn stage_duration_ms(&self, stage: &str) -> u64 {
        self.stages
            .iter()
            .find(|report| report.stage == stage)
            .map_or(0, |report| report.duration_us / 1_000)
    }
}

struct TranscriptPipeline {
    stages: Vec<Box<dyn TranscriptTransform>>,
}

impl TranscriptPipeline {
    fn new(stages: Vec<Box<dyn TranscriptTransform>>) -> Self {
        Self { stages }
    }

    fn standard(resources: TranscriptTransformResources) -> Self {
        let TranscriptTransformResources {
            correction_matcher,
            cli_lexicon,
            ide_context_index,
            homophone_engine,
        } = resources;
        let correction_trace = SharedCorrectionTrace::default();
        Self::new(vec![
            Box::new(CleanupStage),
            Box::new(SmartCorrectionStage {
                matcher: correction_matcher.clone(),
                trace: correction_trace.clone(),
            }),
            Box::new(HomophoneContextStage {
                matcher: correction_matcher.clone(),
                trace: correction_trace.clone(),
                engine: homophone_engine.unwrap_or_else(crate::homophone_context::system_engine),
            }),
            Box::new(SmartFormattingStage {
                cli_lexicon: cli_lexicon.clone(),
            }),
            Box::new(SpokenStructureStage {
                cli_lexicon: cli_lexicon.clone(),
            }),
            Box::new(SpokenNumbersStage {
                correction_matcher,
                correction_trace,
            }),
            Box::new(IdeContextStage {
                index: ide_context_index,
            }),
            Box::new(CliCommandStage {
                lexicon: cli_lexicon,
            }),
        ])
    }

    fn run(
        &self,
        mut text: String,
        context: &TranscriptContext,
        mut observer: Option<&mut dyn StageTextObserver>,
    ) -> Result<TranscriptPipelineOutput, TranscriptPipelineError> {
        let original_text = text.clone();
        let mut reports = Vec::with_capacity(self.stages.len());

        for stage in &self.stages {
            let started = Instant::now();
            let policy = stage.failure_policy();

            if !stage.enabled(context) {
                let report = StageReport {
                    stage: stage.name(),
                    duration_us: started.elapsed().as_micros() as u64,
                    changed: false,
                    outcome: StageOutcome::Skipped,
                    failure_policy: policy,
                };
                log_stage(context, &report);
                if let Some(observer) = observer.as_deref_mut() {
                    observer.observe(&report, &text);
                }
                reports.push(report);
                continue;
            }

            match stage.transform(&text, context) {
                Ok(transformed) => {
                    let changed = transformed != text;
                    text = transformed;
                    let report = StageReport {
                        stage: stage.name(),
                        duration_us: started.elapsed().as_micros() as u64,
                        changed,
                        outcome: StageOutcome::Applied,
                        failure_policy: policy,
                    };
                    log_stage(context, &report);
                    if let Some(observer) = observer.as_deref_mut() {
                        observer.observe(&report, &text);
                    }
                    reports.push(report);
                }
                Err(_error) if policy == StageFailurePolicy::OptionalFallback => {
                    let report = StageReport {
                        stage: stage.name(),
                        duration_us: started.elapsed().as_micros() as u64,
                        changed: false,
                        outcome: StageOutcome::Fallback,
                        failure_policy: policy,
                    };
                    log_stage(context, &report);
                    if let Some(observer) = observer.as_deref_mut() {
                        observer.observe(&report, &text);
                    }
                    reports.push(report);
                }
                Err(error) => {
                    let report = StageReport {
                        stage: stage.name(),
                        duration_us: started.elapsed().as_micros() as u64,
                        changed: false,
                        outcome: StageOutcome::Failed,
                        failure_policy: policy,
                    };
                    log_stage(context, &report);
                    if let Some(observer) = observer.as_deref_mut() {
                        observer.observe(&report, &text);
                    }
                    return Err(TranscriptPipelineError {
                        stage: stage.name(),
                        code: error.code,
                    });
                }
            }
        }

        Ok(TranscriptPipelineOutput {
            original_text,
            text,
            stages: reports,
        })
    }
}

fn log_stage(context: &TranscriptContext, report: &StageReport) {
    tracing::debug!(
        target: "pipeline",
        session_id = context.session_id,
        source = context.source.as_str(),
        source_file = context.source == TranscriptSource::File,
        context_handle_present = context.context_handle.is_some(),
        stage = report.stage,
        duration_us = report.duration_us,
        changed = report.changed,
        outcome = report.outcome.as_str(),
        outcome_code = report.outcome.code(),
        failure_policy = report.failure_policy.as_str(),
        required = report.failure_policy == StageFailurePolicy::Required,
        "transcript_transform_stage: {}",
        report.stage
    );
}

pub(crate) struct TranscriptTransformResources {
    pub correction_matcher: Option<Arc<CorrectionMatcher>>,
    pub cli_lexicon: CliLexicon,
    pub ide_context_index: Option<Arc<IdeContextIndex>>,
    /// `None` uses the on-device FoundationModels engine.
    pub homophone_engine: Option<Arc<dyn crate::homophone_context::HomophoneEngine>>,
}

impl TranscriptTransformResources {
    pub(crate) fn empty() -> Self {
        Self {
            correction_matcher: None,
            cli_lexicon: CliLexicon::from_context(None, &[]),
            ide_context_index: None,
            homophone_engine: None,
        }
    }
}

/// The single authoritative entry point for post-recognition text transforms.
pub(crate) fn transform_transcript(
    text: String,
    context: &TranscriptContext,
    resources: TranscriptTransformResources,
) -> Result<TranscriptPipelineOutput, TranscriptPipelineError> {
    TranscriptPipeline::standard(resources).run(text, context, None)
}

/// Runs the production pipeline while exposing each stage's in-memory output
/// to the local evaluator. This is intentionally crate-private and is never
/// used by the live dictation path.
pub(crate) fn transform_transcript_observed(
    text: String,
    context: &TranscriptContext,
    resources: TranscriptTransformResources,
    observer: &mut dyn StageTextObserver,
) -> Result<TranscriptPipelineOutput, TranscriptPipelineError> {
    TranscriptPipeline::standard(resources).run(text, context, Some(observer))
}

struct CleanupStage;

impl TranscriptTransform for CleanupStage {
    fn name(&self) -> &'static str {
        CLEANUP_STAGE
    }

    fn failure_policy(&self) -> StageFailurePolicy {
        StageFailurePolicy::Required
    }

    fn enabled(&self, context: &TranscriptContext) -> bool {
        context.stages.cleanup_enabled
    }

    fn transform(&self, text: &str, context: &TranscriptContext) -> Result<String, StageError> {
        if text.trim().is_empty() {
            return Ok(text.to_string());
        }
        Ok(crate::cleanup::clean_transcript(
            text,
            CleanupOptions {
                remove_filler: context.stages.cleanup_remove_filler,
                capitalize: context.stages.cleanup_capitalize,
            },
        ))
    }
}

struct SmartCorrectionStage {
    matcher: Option<Arc<CorrectionMatcher>>,
    trace: SharedCorrectionTrace,
}

/// What Smart Correction wrote in one pipeline run, handed to the
/// spoken-numbers stage of the same run. Never logged or persisted.
struct CorrectionTrace {
    /// Smart Correction's output.
    text: String,
    /// Byte ranges in `text` written by explicit aliases.
    explicit: Vec<Range<usize>>,
}

type SharedCorrectionTrace = Arc<Mutex<Option<CorrectionTrace>>>;

struct CliCommandStage {
    lexicon: CliLexicon,
}

struct SmartFormattingStage {
    cli_lexicon: CliLexicon,
}

struct SpokenStructureStage {
    cli_lexicon: CliLexicon,
}

struct SpokenNumbersStage {
    /// Supplies explicit aliases whose spoken form contains digits; they are
    /// matched once numbers have been rendered.
    correction_matcher: Option<Arc<CorrectionMatcher>>,
    correction_trace: SharedCorrectionTrace,
}

struct IdeContextStage {
    index: Option<Arc<IdeContextIndex>>,
}

impl TranscriptTransform for IdeContextStage {
    fn name(&self) -> &'static str {
        IDE_CONTEXT_STAGE
    }

    fn failure_policy(&self) -> StageFailurePolicy {
        StageFailurePolicy::Required
    }

    fn enabled(&self, context: &TranscriptContext) -> bool {
        context.source == TranscriptSource::Live
            && context.stages.ide_context_enabled
            && self.index.is_some()
    }

    fn transform(&self, text: &str, _context: &TranscriptContext) -> Result<String, StageError> {
        Ok(self
            .index
            .as_ref()
            .map_or_else(|| text.to_string(), |index| index.apply(text)))
    }
}

impl TranscriptTransform for SmartFormattingStage {
    fn name(&self) -> &'static str {
        SMART_FORMATTING_STAGE
    }

    fn failure_policy(&self) -> StageFailurePolicy {
        StageFailurePolicy::Required
    }

    fn enabled(&self, context: &TranscriptContext) -> bool {
        context.source == TranscriptSource::Live && context.stages.smart_formatting_enabled
    }

    fn transform(&self, text: &str, context: &TranscriptContext) -> Result<String, StageError> {
        // CLI activation, including an already-canonical command, is
        // authoritative. Prose formatting must never modify that command span.
        if is_cli_utterance(text, context.cli_formatting_mode, &self.cli_lexicon) {
            return Ok(text.to_string());
        }
        Ok(crate::smart_formatting::format_smart_prose(text))
    }
}

impl TranscriptTransform for SpokenStructureStage {
    fn name(&self) -> &'static str {
        SPOKEN_STRUCTURE_STAGE
    }

    fn failure_policy(&self) -> StageFailurePolicy {
        StageFailurePolicy::Required
    }

    fn enabled(&self, context: &TranscriptContext) -> bool {
        context.source == TranscriptSource::Live
            && context.stages.spoken_structure_policy.is_enabled()
    }

    fn transform(&self, text: &str, context: &TranscriptContext) -> Result<String, StageError> {
        if is_cli_utterance(text, context.cli_formatting_mode, &self.cli_lexicon) {
            return Ok(text.to_string());
        }
        Ok(crate::spoken_structure::apply_spoken_structure(
            text,
            context.stages.spoken_structure_policy,
        ))
    }
}

impl TranscriptTransform for SpokenNumbersStage {
    fn name(&self) -> &'static str {
        SPOKEN_NUMBERS_STAGE
    }

    fn failure_policy(&self) -> StageFailurePolicy {
        StageFailurePolicy::Required
    }

    fn enabled(&self, context: &TranscriptContext) -> bool {
        context.stages.spoken_numbers_enabled
    }

    fn transform(&self, text: &str, context: &TranscriptContext) -> Result<String, StageError> {
        // Explicit alias output is literal to number
        // rendering. Its spans are known only while the text is exactly what
        // Smart Correction produced; if Smart Formatting or Spoken Structure
        // rewrote it, the spans are unproven and the digit re-match is skipped.
        let literal = match self.correction_trace.lock_or_recover().take() {
            None => Some(Vec::new()),
            Some(trace) if trace.text == text => Some(trace.explicit),
            Some(_) => None,
        };
        let rendering = crate::spoken_numbers::render_spoken_numbers(
            text,
            context.stages.number_policy(),
            literal.as_deref().unwrap_or_default(),
        );
        Ok(match &self.correction_matcher {
            Some(matcher) if context.stages.smart_correction_enabled && literal.is_some() => {
                matcher.apply_numeric_aliases(
                    &rendering.text,
                    &rendering.rendered,
                    &rendering.literal,
                )
            }
            _ => rendering.text,
        })
    }
}

impl TranscriptTransform for CliCommandStage {
    fn name(&self) -> &'static str {
        CLI_COMMAND_STAGE
    }

    fn failure_policy(&self) -> StageFailurePolicy {
        StageFailurePolicy::Required
    }

    fn enabled(&self, context: &TranscriptContext) -> bool {
        context.source == TranscriptSource::Live && context.stages.cli_command_enabled
    }

    fn transform(&self, text: &str, context: &TranscriptContext) -> Result<String, StageError> {
        Ok(canonicalize_cli(
            text,
            context.cli_formatting_mode,
            &self.lexicon,
        ))
    }
}

impl TranscriptTransform for SmartCorrectionStage {
    fn name(&self) -> &'static str {
        SMART_CORRECTION_STAGE
    }

    fn failure_policy(&self) -> StageFailurePolicy {
        // Correction is an enhancement. If a future matcher implementation can
        // fail, users should still receive the preceding deterministic output.
        StageFailurePolicy::OptionalFallback
    }

    fn enabled(&self, context: &TranscriptContext) -> bool {
        context.stages.smart_correction_enabled
    }

    fn transform(&self, text: &str, context: &TranscriptContext) -> Result<String, StageError> {
        if text.trim().is_empty() {
            return Ok(text.to_string());
        }
        match &self.matcher {
            Some(matcher) if !matcher.is_empty() => {
                let (text, explicit) = matcher.apply_traced_with_variants(
                    text,
                    context.stages.correction_context(),
                    context.source == TranscriptSource::Live,
                );
                *self.trace.lock_or_recover() = Some(CorrectionTrace {
                    text: text.clone(),
                    explicit,
                });
                Ok(text)
            }
            _ => Ok(text.to_string()),
        }
    }
}

struct HomophoneContextStage {
    matcher: Option<Arc<CorrectionMatcher>>,
    trace: SharedCorrectionTrace,
    engine: Arc<dyn crate::homophone_context::HomophoneEngine>,
}

impl TranscriptTransform for HomophoneContextStage {
    fn name(&self) -> &'static str {
        HOMOPHONE_CONTEXT_STAGE
    }

    fn failure_policy(&self) -> StageFailurePolicy {
        // Like Smart Correction, an enhancement: a timeout, an unavailable
        // engine, or a rejected answer delivers the deterministic text.
        StageFailurePolicy::OptionalFallback
    }

    fn enabled(&self, context: &TranscriptContext) -> bool {
        context.source == TranscriptSource::Live
            && context.stages.smart_correction_enabled
            && context.stages.homophone_context_enabled
    }

    fn transform(&self, text: &str, context: &TranscriptContext) -> Result<String, StageError> {
        // Explicit alias spans are authoritative, so they are
        // never offered to the engine. They are known only while the text is
        // exactly Smart Correction's output.
        let mut trace = self.trace.lock_or_recover();
        let protected = match trace.as_ref() {
            Some(trace) if trace.text == text => trace.explicit.clone(),
            Some(_) => return Ok(text.to_string()),
            None => Vec::new(),
        };
        let terms = self
            .matcher
            .as_ref()
            .map(|matcher| matcher.homophone_terms())
            .unwrap_or_default();
        let result =
            crate::homophone_context::run_pass(text, terms, &protected, self.engine.as_ref());
        tracing::info!(
            target: "pipeline",
            session_id = context.session_id,
            event_code = "homophone_context.pass",
            outcome = result.outcome.as_str(),
            flagged = result.flagged,
            engine_us = result.engine_us,
            budget_ms = crate::homophone_context::ENGINE_BUDGET.as_millis() as u64,
            "homophone_context_pass"
        );
        if result.outcome.is_fallback() {
            return Err(StageError::new(result.outcome.as_str()));
        }
        if let Some(trace) = trace.as_mut() {
            trace.explicit =
                crate::homophone_context::shift_ranges(&trace.explicit, &result.replacements);
            trace.text = result.text.clone();
        }
        Ok(result.text)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::Deserialize;
    use std::time::Duration;

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct VocabularyAliasEvalCase {
        name: String,
        input: String,
        output: String,
        cli: bool,
        /// Frozen register for the case; Everyday when absent.
        #[serde(default)]
        mode: Option<crate::state::TextRegister>,
        /// Whether the explicit Tori/Tory aliases are configured. Context
        /// cases leave them out to exercise the built-in contextual variant.
        #[serde(default = "default_true")]
        aliases: bool,
        #[serde(default)]
        project_context: bool,
    }

    fn default_true() -> bool {
        true
    }

    fn live_context(stages: TranscriptStageConfig) -> TranscriptContext {
        TranscriptContext {
            session_id: 7,
            source: TranscriptSource::Live,
            context_handle: None,
            cli_formatting_mode: CliFormattingMode::Auto,
            stages,
        }
    }

    fn all_stages() -> TranscriptStageConfig {
        TranscriptStageConfig {
            cleanup_enabled: true,
            cleanup_remove_filler: true,
            cleanup_capitalize: true,
            smart_correction_enabled: true,
            homophone_context_enabled: false,
            smart_formatting_enabled: false,
            spoken_structure_policy: crate::spoken_structure::SpokenStructurePolicy::Basic,
            spoken_numbers_enabled: true,
            ide_context_enabled: false,
            cli_command_enabled: true,
            text_register: crate::state::TextRegister::Everyday,
        }
    }

    fn correction_matcher() -> Arc<CorrectionMatcher> {
        Arc::new(CorrectionMatcher::build(
            &["useEffect".to_string()],
            &[],
            false,
            false,
        ))
    }

    fn resources(with_matcher: bool) -> TranscriptTransformResources {
        TranscriptTransformResources {
            correction_matcher: with_matcher.then(correction_matcher),
            cli_lexicon: CliLexicon::from_context(None, &[]),
            ide_context_index: None,
            homophone_engine: None,
        }
    }

    fn legacy_transform(
        text: &str,
        stages: TranscriptStageConfig,
        resources: &TranscriptTransformResources,
    ) -> String {
        let text = if stages.cleanup_enabled && !text.trim().is_empty() {
            crate::cleanup::clean_transcript(
                text,
                CleanupOptions {
                    remove_filler: stages.cleanup_remove_filler,
                    capitalize: stages.cleanup_capitalize,
                },
            )
        } else {
            text.to_string()
        };
        let text =
            crate::spoken_structure::apply_spoken_structure(&text, stages.spoken_structure_policy);
        if stages.smart_correction_enabled && !text.trim().is_empty() {
            match &resources.correction_matcher {
                Some(matcher) if !matcher.is_empty() => matcher.apply(&text),
                _ => text,
            }
        } else {
            text
        }
    }

    #[test]
    fn representative_live_fixtures_match_legacy_output_byte_for_byte() {
        let fixture_configs = [
            all_stages(),
            TranscriptStageConfig {
                smart_correction_enabled: false,
                homophone_context_enabled: false,
                ..all_stages()
            },
            TranscriptStageConfig {
                cleanup_enabled: false,
                ..all_stages()
            },
            TranscriptStageConfig {
                spoken_structure_policy: crate::spoken_structure::SpokenStructurePolicy::Off,
                ..all_stages()
            },
        ];
        let fixtures = [
            "um hello new line use effect my email",
            "um the the cat , uh world .",
            "done period new line my email",
            "  preserve   raw spacing  ",
            "",
        ];

        for stages in fixture_configs {
            for fixture in fixtures {
                let expected_resources = resources(true);
                let expected = legacy_transform(fixture, stages, &expected_resources);
                let actual = transform_transcript(
                    fixture.to_string(),
                    &live_context(stages),
                    resources(true),
                )
                .unwrap();
                assert_eq!(
                    actual.text.as_bytes(),
                    expected.as_bytes(),
                    "fixture: {fixture:?}"
                );
            }
        }
    }

    #[test]
    fn standard_pipeline_reports_smart_formatting_before_final_cli_stage() {
        let output = transform_transcript(
            "raw".to_string(),
            &live_context(all_stages()),
            resources(true),
        )
        .unwrap();
        assert_eq!(
            output
                .stages
                .iter()
                .map(|report| report.stage)
                .collect::<Vec<_>>(),
            vec![
                CLEANUP_STAGE,
                SMART_CORRECTION_STAGE,
                HOMOPHONE_CONTEXT_STAGE,
                SMART_FORMATTING_STAGE,
                SPOKEN_STRUCTURE_STAGE,
                SPOKEN_NUMBERS_STAGE,
                IDE_CONTEXT_STAGE,
                CLI_COMMAND_STAGE,
            ]
        );
    }

    #[test]
    fn homophone_tier_is_live_opt_in_and_preserves_authoritative_aliases() {
        use crate::homophone_context::{EngineError, HomophoneEngine};
        use std::sync::atomic::{AtomicUsize, Ordering};
        struct Engine(AtomicUsize);
        impl HomophoneEngine for Engine {
            fn choose(
                &self,
                _: &str,
                prompt: &str,
                _: Duration,
                _: u32,
            ) -> Result<String, EngineError> {
                self.0.fetch_add(1, Ordering::SeqCst);
                // The explicit alias's output is never offered as an option.
                assert!(!prompt.contains("cloud|Claude"));
                Ok("1=queue".into())
            }
        }
        let engine = Arc::new(Engine(AtomicUsize::new(0)));
        let matcher = CorrectionMatcher::build(
            &[],
            &[("weather word".into(), "cloud".into())],
            false,
            false,
        );
        let mut resources = TranscriptTransformResources::empty();
        resources.homophone_engine = Some(engine.clone());
        resources.correction_matcher = Some(Arc::new(matcher));
        let pipeline = TranscriptPipeline::standard(resources);
        let mut context = live_context(TranscriptStageConfig {
            smart_correction_enabled: true,
            ..TranscriptStageConfig::verbatim()
        });
        let run =
            |context: &TranscriptContext| pipeline.run("weather word cue".into(), context, None);
        let output = run(&context).unwrap();
        assert_eq!(output.text, "cloud cue");
        assert_eq!(engine.0.load(Ordering::SeqCst), 0);
        context.stages.homophone_context_enabled = true;
        let output = run(&context).unwrap();
        assert_eq!(output.text, "cloud queue");
        let report = output
            .stages
            .iter()
            .find(|s| s.stage == HOMOPHONE_CONTEXT_STAGE)
            .unwrap();
        assert_eq!(report.failure_policy, StageFailurePolicy::OptionalFallback);
        assert_eq!(report.outcome, StageOutcome::Applied);
        assert!(report.changed);
        assert_eq!(engine.0.load(Ordering::SeqCst), 1);
        context.stages.smart_correction_enabled = false;
        run(&context).unwrap();
        context.stages.smart_correction_enabled = true;
        context.source = TranscriptSource::File;
        run(&context).unwrap();
        assert_eq!(engine.0.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn homophone_engine_failure_is_reported_as_optional_fallback() {
        let context = live_context(TranscriptStageConfig {
            smart_correction_enabled: true,
            homophone_context_enabled: true,
            ..TranscriptStageConfig::verbatim()
        });
        // Exercise the production default engine with the user setting on.
        let resources = TranscriptTransformResources::empty();
        let output = transform_transcript("the cue".into(), &context, resources).unwrap();
        assert_eq!(output.text, "the cue");
        let report = output
            .stages
            .iter()
            .find(|s| s.stage == HOMOPHONE_CONTEXT_STAGE)
            .unwrap();
        assert_eq!(report.outcome, StageOutcome::Fallback);
        assert!(!report.changed);
    }

    #[test]
    fn ide_context_runs_after_generic_resources_and_before_authoritative_cli() {
        let root = std::env::temp_dir().join(format!(
            "murmur-transform-ide-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(root.join("src")).unwrap();
        std::fs::write(
            root.join("src/recording.rs"),
            "fn localProjectSymbol() { localProjectSymbol(); }",
        )
        .unwrap();
        let ide_index = crate::ide_context::build_index(1, &[root.to_string_lossy().to_string()])
            .unwrap()
            .index;
        let stages = TranscriptStageConfig {
            cleanup_enabled: false,
            cleanup_remove_filler: false,
            cleanup_capitalize: false,
            smart_correction_enabled: true,
            homophone_context_enabled: false,
            smart_formatting_enabled: false,
            spoken_structure_policy: crate::spoken_structure::SpokenStructurePolicy::Off,
            spoken_numbers_enabled: false,
            ide_context_enabled: true,
            cli_command_enabled: true,
            text_register: crate::state::TextRegister::Everyday,
        };
        let output = transform_transcript(
            "use effect mention recording dot rs and local project symbol".to_string(),
            &live_context(stages),
            TranscriptTransformResources {
                correction_matcher: Some(correction_matcher()),
                ide_context_index: Some(ide_index),
                ..TranscriptTransformResources::empty()
            },
        )
        .unwrap();

        assert_eq!(
            output.text,
            "useEffect @src/recording.rs and localProjectSymbol"
        );
        assert!(output.stages[1].changed);
        assert_eq!(output.stages[3].outcome, StageOutcome::Skipped);
        assert_eq!(output.stages[4].outcome, StageOutcome::Skipped);
        assert_eq!(output.stages[5].outcome, StageOutcome::Skipped);
        assert!(output.stages[6].changed);
        assert_eq!(output.stages[7].stage, CLI_COMMAND_STAGE);
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn cleanup_stage_can_be_enabled_independently() {
        let stages = TranscriptStageConfig {
            cleanup_enabled: true,
            cleanup_remove_filler: true,
            cleanup_capitalize: true,
            smart_correction_enabled: false,
            homophone_context_enabled: false,
            smart_formatting_enabled: false,
            spoken_structure_policy: crate::spoken_structure::SpokenStructurePolicy::Off,
            spoken_numbers_enabled: false,
            ide_context_enabled: false,
            cli_command_enabled: false,
            text_register: crate::state::TextRegister::Everyday,
        };
        let output = transform_transcript(
            "um the the cat , world .".to_string(),
            &live_context(stages),
            TranscriptTransformResources::empty(),
        )
        .unwrap();
        assert_eq!(output.text, "The cat, world.");
    }

    #[test]
    fn spoken_structure_basic_policy_can_be_enabled_independently() {
        let stages = TranscriptStageConfig {
            cleanup_enabled: false,
            cleanup_remove_filler: false,
            cleanup_capitalize: false,
            smart_correction_enabled: false,
            homophone_context_enabled: false,
            smart_formatting_enabled: false,
            spoken_structure_policy: crate::spoken_structure::SpokenStructurePolicy::Basic,
            spoken_numbers_enabled: false,
            ide_context_enabled: false,
            cli_command_enabled: false,
            text_register: crate::state::TextRegister::Everyday,
        };
        let output = transform_transcript(
            "hello new line my email".to_string(),
            &live_context(stages),
            resources(false),
        )
        .unwrap();
        assert_eq!(output.text, "hello\nmy email");
    }

    #[test]
    fn spoken_structure_policy_matrix_has_one_owner() {
        let cases = [
            (
                false,
                crate::spoken_structure::SpokenStructurePolicy::Off,
                "hello period root slash users",
            ),
            (
                false,
                crate::spoken_structure::SpokenStructurePolicy::Basic,
                "hello. root slash users",
            ),
            (
                true,
                crate::spoken_structure::SpokenStructurePolicy::Extended,
                "hello. root/users",
            ),
            (
                true,
                crate::spoken_structure::SpokenStructurePolicy::Union,
                "hello. root/users",
            ),
        ];

        for (smart_formatting, policy, expected) in cases {
            let stages = TranscriptStageConfig {
                smart_formatting_enabled: smart_formatting,
                spoken_structure_policy: policy,
                ..TranscriptStageConfig::verbatim()
            };
            let output = transform_transcript(
                "hello period root slash users".to_string(),
                &live_context(stages),
                TranscriptTransformResources::empty(),
            )
            .unwrap();
            assert_eq!(output.text, expected, "policy: {policy:?}");
            assert_eq!(
                output
                    .stages
                    .iter()
                    .filter(|report| report.stage == SPOKEN_STRUCTURE_STAGE)
                    .count(),
                1
            );
        }
    }

    #[test]
    fn scratch_that_observes_boundaries_created_by_spoken_structure() {
        let stages = TranscriptStageConfig {
            spoken_structure_policy: crate::spoken_structure::SpokenStructurePolicy::Basic,
            ..TranscriptStageConfig::verbatim()
        };
        for (input, expected) in [
            ("one period two scratch that", "one."),
            ("hello new line world scratch that", "hello\n"),
        ] {
            let output = transform_transcript(
                input.to_string(),
                &live_context(stages),
                TranscriptTransformResources::empty(),
            )
            .unwrap();
            assert_eq!(output.text, expected);
        }
    }

    #[test]
    fn smart_correction_stage_can_be_enabled_independently() {
        let stages = TranscriptStageConfig {
            cleanup_enabled: false,
            cleanup_remove_filler: false,
            cleanup_capitalize: false,
            smart_correction_enabled: true,
            homophone_context_enabled: false,
            smart_formatting_enabled: false,
            spoken_structure_policy: crate::spoken_structure::SpokenStructurePolicy::Off,
            spoken_numbers_enabled: false,
            ide_context_enabled: false,
            cli_command_enabled: false,
            text_register: crate::state::TextRegister::Everyday,
        };
        let output = transform_transcript(
            "use effect".to_string(),
            &live_context(stages),
            resources(true),
        )
        .unwrap();
        assert_eq!(output.text, "useEffect");
    }

    #[test]
    fn file_context_preserves_raw_text_and_reports_skipped_stages() {
        let context = TranscriptContext {
            session_id: 11,
            source: TranscriptSource::File,
            context_handle: None,
            cli_formatting_mode: CliFormattingMode::Auto,
            stages: TranscriptStageConfig::verbatim(),
        };
        let raw = "um hello new line use effect   ";
        let output = transform_transcript(raw.to_string(), &context, resources(true)).unwrap();
        assert_eq!(output.text.as_bytes(), raw.as_bytes());
        assert_eq!(output.original_text.as_bytes(), raw.as_bytes());
        assert_eq!(output.stages.len(), 8);
        assert!(output
            .stages
            .iter()
            .all(|stage| stage.outcome == StageOutcome::Skipped));
    }

    #[test]
    fn file_source_normalizes_content_but_never_runs_dictation_command_stages() {
        // Settings that would enable every stage for live dictation.
        let stages = TranscriptStageConfig {
            smart_formatting_enabled: true,
            homophone_context_enabled: true,
            ide_context_enabled: true,
            ..all_stages()
        };
        let context = TranscriptContext {
            source: TranscriptSource::File,
            ..live_context(stages)
        };
        let matcher = Arc::new(CorrectionMatcher::build(
            &[],
            &[("pineapple".to_string(), "Widgetron".to_string())],
            false,
            false,
        ));
        let resources = TranscriptTransformResources {
            correction_matcher: Some(matcher),
            ..resources(false)
        };
        // Spoken commands and a restatement cue are content in a recording,
        // not instructions: they must survive. Aliases, times and fillers are
        // normalized as in dictation.
        let raw = "um meet at four thirty p.m. on Tuesday, I mean, I love pineapple pizza, new line, npm run dev";
        let output = transform_transcript(raw.to_string(), &context, resources).unwrap();
        assert_eq!(
            output.text,
            "Meet at 4:30 p.m. on Tuesday, I mean, I love Widgetron pizza, new line, npm run dev"
        );
        assert_eq!(output.original_text, raw);
        let outcome = |name: &str| {
            output
                .stages
                .iter()
                .find(|stage| stage.stage == name)
                .unwrap()
                .outcome
        };
        for name in [CLEANUP_STAGE, SMART_CORRECTION_STAGE, SPOKEN_NUMBERS_STAGE] {
            assert_eq!(outcome(name), StageOutcome::Applied, "{name}");
        }
        for name in [
            HOMOPHONE_CONTEXT_STAGE,
            SMART_FORMATTING_STAGE,
            SPOKEN_STRUCTURE_STAGE,
            IDE_CONTEXT_STAGE,
            CLI_COMMAND_STAGE,
        ] {
            assert_eq!(outcome(name), StageOutcome::Skipped, "{name}");
        }
    }

    #[test]
    fn cli_stage_runs_after_correction_and_keeps_original_in_memory() {
        let stages = TranscriptStageConfig {
            cleanup_enabled: false,
            cleanup_remove_filler: false,
            cleanup_capitalize: false,
            smart_correction_enabled: true,
            homophone_context_enabled: false,
            smart_formatting_enabled: false,
            spoken_structure_policy: crate::spoken_structure::SpokenStructurePolicy::Off,
            spoken_numbers_enabled: false,
            ide_context_enabled: false,
            cli_command_enabled: true,
            text_register: crate::state::TextRegister::Everyday,
        };
        let raw = "NPM run Tauri dev";
        let output = transform_transcript(
            raw.to_string(),
            &live_context(stages),
            TranscriptTransformResources::empty(),
        )
        .unwrap();
        assert_eq!(output.original_text, raw);
        assert_eq!(output.text, "npm run tauri dev");
        assert_eq!(output.stages[1].stage, SMART_CORRECTION_STAGE);
        assert_eq!(output.stages[3].stage, SMART_FORMATTING_STAGE);
        assert_eq!(output.stages[4].stage, SPOKEN_STRUCTURE_STAGE);
        assert_eq!(output.stages[5].stage, SPOKEN_NUMBERS_STAGE);
        assert_eq!(output.stages[6].stage, IDE_CONTEXT_STAGE);
        assert_eq!(output.stages[7].stage, CLI_COMMAND_STAGE);
    }

    #[test]
    fn cli_stage_formats_explicit_inline_slash_references_without_rewriting_prose() {
        let stages = TranscriptStageConfig {
            cleanup_enabled: false,
            cleanup_remove_filler: false,
            cleanup_capitalize: false,
            smart_correction_enabled: false,
            homophone_context_enabled: false,
            smart_formatting_enabled: true,
            spoken_structure_policy: crate::spoken_structure::SpokenStructurePolicy::Extended,
            spoken_numbers_enabled: false,
            ide_context_enabled: false,
            cli_command_enabled: true,
            text_register: crate::state::TextRegister::Everyday,
        };
        let raw = "I'm missing skills like slash command chat and slash command vault dash out.";
        let output = transform_transcript(
            raw.to_string(),
            &live_context(stages),
            TranscriptTransformResources::empty(),
        )
        .unwrap();
        assert_eq!(output.text, "I'm missing skills like /chat and /vault-out.");
        assert!(!output.stages[3].changed);
        assert!(!output.stages[4].changed);
        assert!(output.stages[7].changed);
    }

    #[test]
    fn vocabulary_alias_eval() {
        let cases: Vec<VocabularyAliasEvalCase> =
            serde_json::from_str(include_str!("../../../bench/vocabulary-aliases.json")).unwrap();
        for case in cases {
            let stages = TranscriptStageConfig {
                cleanup_enabled: false,
                cleanup_remove_filler: false,
                cleanup_capitalize: false,
                smart_correction_enabled: true,
                homophone_context_enabled: false,
                smart_formatting_enabled: false,
                spoken_structure_policy: crate::spoken_structure::SpokenStructurePolicy::Off,
                spoken_numbers_enabled: false,
                ide_context_enabled: false,
                cli_command_enabled: case.cli,
                text_register: case.mode.unwrap_or(crate::state::TextRegister::Everyday),
            };
            let aliases = [
                ("Tori".to_string(), "Tauri".to_string()),
                ("Tory".to_string(), "Tauri".to_string()),
            ];
            let matcher = Arc::new(CorrectionMatcher::build(
                &["Tauri".to_string()],
                if case.aliases { &aliases[..] } else { &[] },
                true,
                false,
            ));
            let mut context = live_context(stages);
            context.stages.ide_context_enabled = case.project_context;
            let output = transform_transcript(
                case.input.clone(),
                &context,
                TranscriptTransformResources {
                    correction_matcher: Some(matcher),
                    ..TranscriptTransformResources::empty()
                },
            )
            .unwrap();
            assert_eq!(output.text, case.output, "alias eval case: {}", case.name);
        }
    }

    #[test]
    fn smart_formatting_is_live_opt_in_and_keeps_cli_authoritative() {
        let stages = TranscriptStageConfig {
            cleanup_enabled: false,
            cleanup_remove_filler: false,
            cleanup_capitalize: false,
            smart_correction_enabled: false,
            homophone_context_enabled: false,
            smart_formatting_enabled: true,
            spoken_structure_policy: crate::spoken_structure::SpokenStructurePolicy::Extended,
            spoken_numbers_enabled: false,
            ide_context_enabled: false,
            cli_command_enabled: true,
            text_register: crate::state::TextRegister::Everyday,
        };
        let prose = transform_transcript(
            "The tasks are first review second ship".to_string(),
            &live_context(stages),
            TranscriptTransformResources::empty(),
        )
        .unwrap();
        assert_eq!(prose.text, "The tasks are:\n1. Review\n2. Ship");
        assert!(prose.stages[3].changed);
        assert_eq!(prose.stages[3].stage, SMART_FORMATTING_STAGE);
        assert_eq!(prose.stages[4].stage, SPOKEN_STRUCTURE_STAGE);
        assert_eq!(prose.stages[5].stage, SPOKEN_NUMBERS_STAGE);
        assert_eq!(prose.stages[6].stage, IDE_CONTEXT_STAGE);
        assert_eq!(prose.stages[7].stage, CLI_COMMAND_STAGE);

        let command = transform_transcript(
            "command echo open quote first second close quote".to_string(),
            &live_context(stages),
            TranscriptTransformResources::empty(),
        )
        .unwrap();
        assert!(!command.stages[3].changed);
        assert_eq!(command.text, "echo \"first second\"");

        let mut cli_profile_context = live_context(stages);
        cli_profile_context.cli_formatting_mode = CliFormattingMode::Enabled;
        let profile_command = transform_transcript(
            "The tasks are first review second ship".to_string(),
            &cli_profile_context,
            TranscriptTransformResources::empty(),
        )
        .unwrap();
        assert!(!profile_command.stages[3].changed);
        assert_eq!(
            profile_command.text,
            "The tasks are first review second ship"
        );
    }

    #[test]
    fn disabled_smart_formatting_preserves_live_prose_byte_for_byte() {
        let raw = "The tasks are first review second ship";
        let output = transform_transcript(
            raw.to_string(),
            &live_context(TranscriptStageConfig::verbatim()),
            TranscriptTransformResources::empty(),
        )
        .unwrap();
        assert_eq!(output.text.as_bytes(), raw.as_bytes());
        assert_eq!(output.stages[3].outcome, StageOutcome::Skipped);
    }

    #[test]
    fn spoken_numbers_are_an_independent_live_dictation_stage() {
        let stages = TranscriptStageConfig {
            spoken_numbers_enabled: true,
            ..TranscriptStageConfig::verbatim()
        };
        let output = transform_transcript(
            "eight hundred fifty-seven and ten million one hundred three thousand four hundred forty-five"
                .to_string(),
            &live_context(stages),
            TranscriptTransformResources::empty(),
        )
        .unwrap();

        assert_eq!(output.text, "857 and 10,103,445");
        assert_eq!(output.stages[5].stage, SPOKEN_NUMBERS_STAGE);
        assert!(output.stages[5].changed);
    }

    #[test]
    fn digit_clock_times_render_only_where_spoken_numbers_run() {
        let raw = "Meet at 4 30 p.m.";
        let numbers = TranscriptStageConfig {
            spoken_numbers_enabled: true,
            ..TranscriptStageConfig::verbatim()
        };
        let run = |context: TranscriptContext| {
            transform_transcript(
                raw.to_string(),
                &context,
                TranscriptTransformResources::empty(),
            )
            .unwrap()
            .text
        };
        assert_eq!(run(live_context(numbers)), "Meet at 4:30 p.m.");
        // Verbatim dictation stays literal; imported files format numbers too.
        assert_eq!(run(live_context(TranscriptStageConfig::verbatim())), raw);
        let mut imported = live_context(numbers);
        imported.source = TranscriptSource::File;
        assert_eq!(run(imported), "Meet at 4:30 p.m.");
    }

    #[test]
    fn spoken_numbers_follow_the_frozen_register() {
        use crate::state::TextRegister;

        let run = |register: TextRegister, ide_context_enabled: bool, raw: &str| {
            let stages = TranscriptStageConfig {
                spoken_numbers_enabled: true,
                ide_context_enabled,
                text_register: register,
                ..TranscriptStageConfig::verbatim()
            };
            transform_transcript(
                raw.to_string(),
                &live_context(stages),
                TranscriptTransformResources::empty(),
            )
            .unwrap()
            .text
        };
        let raw = "two of them meet at four thirty PM on port eight zero eight zero";
        for register in [
            TextRegister::Everyday,
            TextRegister::Messages,
            TextRegister::Email,
            TextRegister::Notes,
        ] {
            assert_eq!(
                run(register, false, raw),
                "two of them meet at 4:30 PM on port 8080"
            );
        }
        for register in [TextRegister::Technical, TextRegister::Terminal] {
            assert_eq!(
                run(register, false, raw),
                "2 of them meet at 4:30 PM on port 8080"
            );
            assert_eq!(run(register, false, "eight zero eight zero"), "8080");
        }
        // Local project context is an explicit code signal in any register.
        assert_eq!(
            run(TextRegister::Everyday, true, raw),
            "2 of them meet at 4:30 PM on port 8080"
        );
    }

    #[test]
    fn explicit_aliases_with_digits_match_the_rendered_numbers() {
        // An alias is naturally written against final text, where numbers are
        // already digits, but Smart Correction runs before spoken numbers.
        let aliases = vec![
            ("GPT 5".to_string(), "GPT-5".to_string()),
            ("20 pages".to_string(), "twenty pages".to_string()),
        ];
        let matcher = Arc::new(CorrectionMatcher::build(&[], &aliases, false, false));
        let run =
            |register: crate::state::TextRegister, smart_correction_enabled: bool, raw: &str| {
                let stages = TranscriptStageConfig {
                    smart_correction_enabled,
                    spoken_numbers_enabled: true,
                    text_register: register,
                    ..TranscriptStageConfig::verbatim()
                };
                transform_transcript(
                    raw.to_string(),
                    &live_context(stages),
                    TranscriptTransformResources {
                        correction_matcher: Some(matcher.clone()),
                        ..TranscriptTransformResources::empty()
                    },
                )
                .unwrap()
                .text
            };
        let technical = crate::state::TextRegister::Technical;
        assert_eq!(run(technical, true, "GPT five is out"), "GPT-5 is out");
        assert_eq!(run(technical, true, "GPT 5 is out"), "GPT-5 is out");
        assert_eq!(
            run(
                crate::state::TextRegister::Everyday,
                true,
                "read twenty pages"
            ),
            "read twenty pages"
        );
        // Disabled Smart Correction keeps every alias off.
        assert_eq!(run(technical, false, "GPT five is out"), "GPT 5 is out");
    }

    fn run_with_matcher(
        matcher: CorrectionMatcher,
        stages: TranscriptStageConfig,
        raw: &str,
    ) -> String {
        transform_transcript(
            raw.to_string(),
            &live_context(stages),
            TranscriptTransformResources {
                correction_matcher: Some(Arc::new(matcher)),
                ..TranscriptTransformResources::empty()
            },
        )
        .unwrap()
        .text
    }

    fn correction_and_numbers(register: crate::state::TextRegister) -> TranscriptStageConfig {
        TranscriptStageConfig {
            smart_correction_enabled: true,
            homophone_context_enabled: false,
            spoken_numbers_enabled: true,
            text_register: register,
            ..TranscriptStageConfig::verbatim()
        }
    }

    #[test]
    fn personal_alias_variants_respect_scope_source_and_verbatim() {
        use crate::state::{TextRegister, VocabularyEntry, VocabularyScope};
        use crate::vocabulary_alias::{CorrectionMatcherSet, VocabularyExperiments};

        let app = "com.example.Editor";
        let entries = [
            VocabularyEntry {
                id: "north".into(),
                written: "twenty books".into(),
                aliases: vec!["north star".into()],
                enabled: true,
                scope: VocabularyScope::App {
                    bundle_id: app.into(),
                },
            },
            VocabularyEntry {
                id: "east".into(),
                written: "EastBank".into(),
                aliases: vec!["east bank".into()],
                enabled: true,
                scope: VocabularyScope::Global,
            },
            VocabularyEntry {
                id: "east-explicit".into(),
                written: "East Branch".into(),
                aliases: vec!["east-bank".into()],
                enabled: true,
                scope: VocabularyScope::Global,
            },
        ];
        let build = |enabled| {
            CorrectionMatcherSet::build_with_contextual_code_terms(
                &[],
                &entries,
                &[],
                false,
                false,
                VocabularyExperiments {
                    personal_alias_variants: enabled,
                    ..Default::default()
                },
            )
        };
        let baseline = build(false);
        let experimental = build(true);
        let live = live_context(correction_and_numbers(TextRegister::Everyday));
        let file = TranscriptContext {
            source: TranscriptSource::File,
            ..live.clone()
        };
        let verbatim = live_context(TranscriptStageConfig::verbatim());
        let run = |set: &CorrectionMatcherSet, app, context, raw: &str| {
            transform_transcript(
                raw.to_string(),
                context,
                TranscriptTransformResources {
                    correction_matcher: Some(set.select(app)),
                    ..TranscriptTransformResources::empty()
                },
            )
            .unwrap()
            .text
        };
        let raw = "(NORTH-STAR), then east-bank.";
        assert_eq!(
            run(&baseline, Some(app), &live, raw),
            "(NORTH-STAR), then East Branch."
        );
        assert_eq!(
            run(&experimental, Some(app), &live, raw),
            "(twenty books), then East Branch."
        );
        assert_eq!(
            run(&experimental, None, &live, raw),
            run(&baseline, None, &live, raw)
        );
        assert_eq!(
            run(&experimental, Some(app), &file, raw),
            run(&baseline, Some(app), &file, raw)
        );
        assert_eq!(run(&experimental, Some(app), &verbatim, raw), raw);
        for raw in [
            "north-star.net",
            "north-star_backup",
            "super-north-star",
            "north-star\u{301}",
            "north — star",
        ] {
            assert_eq!(run(&experimental, Some(app), &live, raw), raw);
        }
    }

    #[test]
    fn safe_vocabulary_changes_only_live_dictation_with_the_flag_on() {
        use crate::state::{TextRegister, VocabularyEntry, VocabularyScope};
        use crate::vocabulary_alias::{CorrectionMatcherSet, VocabularyExperiments};

        let entries = ["useContext", "retryPolicy", "Tauri"].map(|written| VocabularyEntry {
            id: written.into(),
            written: written.into(),
            aliases: if written == "retryPolicy" {
                vec!["try again rule".into()]
            } else {
                Vec::new()
            },
            enabled: true,
            scope: VocabularyScope::Global,
        });
        let build = |prose_guard| {
            CorrectionMatcherSet::build_with_contextual_code_terms(
                &[],
                &entries,
                &[],
                true,
                false,
                VocabularyExperiments {
                    prose_guard,
                    ..Default::default()
                },
            )
        };
        let (off, on) = (build(false), build(true));
        let live = live_context(correction_and_numbers(TextRegister::Technical));
        let file = TranscriptContext {
            source: TranscriptSource::File,
            ..live.clone()
        };
        let verbatim = live_context(TranscriptStageConfig::verbatim());
        let run = |set: &CorrectionMatcherSet, context, raw: &str| {
            transform_transcript(
                raw.to_string(),
                context,
                TranscriptTransformResources {
                    correction_matcher: Some(set.select(None)),
                    ..TranscriptTransformResources::empty()
                },
            )
            .unwrap()
            .text
        };
        for (raw, flag_off, flag_on) in [
            (
                "Readers use context to guess.",
                "Readers useContext to guess.",
                "Readers use context to guess.",
            ),
            (
                "The school has a retry policy.",
                "The school has a retryPolicy.",
                "The school has a retry policy.",
            ),
            (
                "Tori is coming to dinner.",
                "Tauri is coming to dinner.",
                "Tori is coming to dinner.",
            ),
            (
                "Pass the retry policy to the client.",
                "Pass the retryPolicy to the client.",
                "Pass the retryPolicy to the client.",
            ),
            // A phrase the user saved is always applied.
            (
                "Try again rule for exams.",
                "retryPolicy for exams.",
                "retryPolicy for exams.",
            ),
        ] {
            assert_eq!(run(&off, &live, raw), flag_off);
            assert_eq!(run(&on, &live, raw), flag_on);
            assert_eq!(run(&on, &file, raw), run(&off, &file, raw));
            assert_eq!(run(&on, &file, raw), flag_off);
            assert_eq!(run(&on, &verbatim, raw), raw);
        }
    }

    #[test]
    fn digit_rule_re_match_never_repeats_a_correction() {
        // Review B1: `read 5` became `read five pages pages`.
        let aliases = [("5".to_string(), "five pages".to_string())];
        for raw in ["read 5", "read five"] {
            let matcher = CorrectionMatcher::build(&[], &aliases, false, false);
            assert_eq!(
                run_with_matcher(
                    matcher,
                    correction_and_numbers(crate::state::TextRegister::Technical),
                    raw
                ),
                "read five pages",
                "{raw}"
            );
        }
    }

    #[test]
    fn explicit_alias_output_stays_literal_to_digit_alias_re_matching() {
        // Review B1: a digit alias `20 pages` overrode an alias's output.
        let pairs = [
            ("page count".to_string(), "twenty pages".to_string()),
            ("20 pages".to_string(), "twenty sheets".to_string()),
            ("20 books".to_string(), "twenty volumes".to_string()),
        ];
        let run = |register, raw: &str| {
            let matcher = CorrectionMatcher::build(&[], &pairs, false, false);
            run_with_matcher(matcher, correction_and_numbers(register), raw)
        };
        for register in [
            crate::state::TextRegister::Everyday,
            crate::state::TextRegister::Technical,
        ] {
            assert_eq!(run(register, "page count"), "twenty pages", "{register:?}");
            // The explicit canonical form is protected wherever it is heard.
            assert_eq!(
                run(register, "page count, then twenty pages"),
                "twenty pages, then twenty pages",
                "{register:?}"
            );
            // Number words outside explicit output still render and still
            // meet a digit alias.
            assert_eq!(
                run(register, "page count, then twenty books"),
                "twenty pages, then twenty volumes",
                "{register:?}"
            );
        }
    }

    #[test]
    fn digit_rule_re_match_fails_closed_after_an_intermediate_rewrite() {
        // If Spoken Structure rewrites the text after Smart Correction, the
        // explicit spans are unproven: numbers render as before and no digit
        // alias can override explicit output.
        let pairs = [
            ("page count".to_string(), "twenty pages".to_string()),
            ("20 pages".to_string(), "twenty sheets".to_string()),
        ];
        let matcher = CorrectionMatcher::build(&[], &pairs, false, false);
        let stages = TranscriptStageConfig {
            spoken_structure_policy: crate::spoken_structure::SpokenStructurePolicy::Basic,
            ..correction_and_numbers(crate::state::TextRegister::Everyday)
        };
        assert_eq!(
            run_with_matcher(matcher, stages, "page count comma done"),
            "20 pages, done"
        );
    }

    #[test]
    fn spoken_slash_punctuation_and_number_labels_compose_in_pipeline_order() {
        let stages = TranscriptStageConfig {
            smart_formatting_enabled: true,
            spoken_structure_policy: crate::spoken_structure::SpokenStructurePolicy::Extended,
            spoken_numbers_enabled: true,
            ..TranscriptStageConfig::verbatim()
        };
        let output = transform_transcript(
            "slash step one question mark".to_string(),
            &live_context(stages),
            TranscriptTransformResources::empty(),
        )
        .unwrap();

        assert_eq!(output.text, "/step 1?");
        assert_eq!(output.stages[3].stage, SMART_FORMATTING_STAGE);
        assert!(!output.stages[3].changed);
        assert_eq!(output.stages[4].stage, SPOKEN_STRUCTURE_STAGE);
        assert!(output.stages[4].changed);
        assert_eq!(output.stages[5].stage, SPOKEN_NUMBERS_STAGE);
        assert!(output.stages[5].changed);
    }

    struct AppendStage {
        name: &'static str,
        suffix: &'static str,
    }

    impl TranscriptTransform for AppendStage {
        fn name(&self) -> &'static str {
            self.name
        }

        fn failure_policy(&self) -> StageFailurePolicy {
            StageFailurePolicy::Required
        }

        fn enabled(&self, _context: &TranscriptContext) -> bool {
            true
        }

        fn transform(
            &self,
            text: &str,
            _context: &TranscriptContext,
        ) -> Result<String, StageError> {
            Ok(format!("{text}{}", self.suffix))
        }
    }

    #[test]
    fn internal_test_stage_composes_in_order_without_recording_orchestration() {
        let pipeline = TranscriptPipeline::new(vec![
            Box::new(AppendStage {
                name: "first",
                suffix: "-a",
            }),
            Box::new(AppendStage {
                name: "second",
                suffix: "-b",
            }),
        ]);
        let output = pipeline
            .run("raw".to_string(), &live_context(all_stages()), None)
            .unwrap();
        assert_eq!(output.text, "raw-a-b");
        assert_eq!(
            output.stages.iter().map(|s| s.stage).collect::<Vec<_>>(),
            vec!["first", "second"]
        );
    }

    struct FailingStage {
        policy: StageFailurePolicy,
    }

    impl TranscriptTransform for FailingStage {
        fn name(&self) -> &'static str {
            "failing"
        }

        fn failure_policy(&self) -> StageFailurePolicy {
            self.policy
        }

        fn enabled(&self, _context: &TranscriptContext) -> bool {
            true
        }

        fn transform(
            &self,
            _text: &str,
            _context: &TranscriptContext,
        ) -> Result<String, StageError> {
            Err(StageError::new("fixture_failure"))
        }
    }

    #[test]
    fn required_stage_failure_stops_the_pipeline() {
        let pipeline = TranscriptPipeline::new(vec![Box::new(FailingStage {
            policy: StageFailurePolicy::Required,
        })]);
        let error = match pipeline.run("raw".to_string(), &live_context(all_stages()), None) {
            Ok(_) => panic!("required stage failure unexpectedly succeeded"),
            Err(error) => error,
        };
        assert_eq!(error.stage, "failing");
        assert_eq!(error.code, "fixture_failure");
    }

    #[test]
    fn optional_stage_failure_falls_back_to_previous_text_and_continues() {
        let pipeline = TranscriptPipeline::new(vec![
            Box::new(FailingStage {
                policy: StageFailurePolicy::OptionalFallback,
            }),
            Box::new(AppendStage {
                name: "after",
                suffix: "-kept",
            }),
        ]);
        let output = pipeline
            .run("raw".to_string(), &live_context(all_stages()), None)
            .unwrap();
        assert_eq!(output.text, "raw-kept");
        assert_eq!(output.stages[0].outcome, StageOutcome::Fallback);
        assert!(!output.stages[0].changed);
    }
}
