//! Compare installed recognition models, and the text paths after them, on one
//! fixture corpus (`examples/pipeline_compare`, `scripts/murmur_pipeline_compare.py`).
//!
//! Performance Lab (`benchmark.rs`) runs every model in the app's own process.
//! That suits a user picking a model, but the first load is then never cold and
//! one model's memory shows up in the next one's. Here one process measures one
//! model in one [`Mode`], and the script starts a fresh process for each.
//!
//! Reports carry counts and durations, never text. Fixtures outside the bundled
//! corpus are numbered, because a file name can say what a recording is about.

mod stability;
mod usage;

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::Serialize;

use crate::cli_command::CliLexicon;
use crate::commands::recording as live;
use crate::correction::CorrectionMatcher;
use crate::model_runtime::{self, StopStrategy};
use crate::transcriber::whisper::WhisperPreviewBackend;
use crate::transcriber::{self, PreviewPass, TranscriptionBackend};
use crate::transcript_transform::{
    transform_transcript, TranscriptContext, TranscriptSource, TranscriptStageConfig,
    TranscriptTransformResources,
};
pub use stability::Stability;
use stability::{Replay, ReplaySchedule, StabilityMeter, Tick};
pub use usage::{read as read_usage, ProcessUsage};

pub const REPORT_VERSION: u32 = 1;
const SAMPLES_PER_MS: f64 = 16.0;
const SAMPLES_PER_SECOND: usize = 16_000;
const VAD_THRESHOLD: f32 = 0.5;
/// Text paths take microseconds, so one run is mostly timer noise.
const TRANSFORM_RUNS: usize = 25;
/// How long to watch the counters before the model is loaded.
const IDLE_WINDOW: Duration = Duration::from_secs(2);
const BUNDLED_IDS: &[&str] = &[
    "disfluent",
    "fast",
    "jargon",
    "long",
    "medium",
    "numbers",
    "short",
    "xlong",
    "xxlong",
];

/// What the GPU and Neural Engine did, for the whole Mac. `None` means the
/// counter could not be read, which is not the same as no work.
///
/// macOS shows an ordinary process no Neural Engine energy, so its memory
/// traffic stands in: it is zero while the engine idles and grows with work.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HardwareUse {
    pub gpu_energy_mj: Option<f64>,
    pub gpu_memory_traffic_mb: Option<f64>,
    pub neural_engine_memory_traffic_mb: Option<f64>,
}

/// Reads those counters. The app never does, so the example supplies this.
pub trait HardwareMeter {
    fn start(&mut self);
    /// Use since the last `start`.
    fn stop(&mut self) -> Option<HardwareUse>;
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Mode {
    /// First load and first decode of a process that has done nothing else.
    Cold,
    /// Repeated decodes, accuracy, and the text paths.
    Warm,
    /// Live words replayed on the app's schedule.
    Streaming,
    /// The wait after Stop, for dictations of every length.
    Stop,
}

pub struct Options {
    pub mode: Mode,
    pub model: String,
    pub audio_dir: PathBuf,
    pub iterations: usize,
    /// The clip [`Mode::Cold`] decodes; see [`cold_fixture`].
    pub cold_fixture: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelSummary {
    pub model_name: &'static str,
    pub label: &'static str,
    pub backend: &'static str,
    pub accelerator: &'static str,
    pub supported: bool,
    pub installed: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub schema_version: u32,
    pub app_version: &'static str,
    pub mode: Mode,
    pub model: ModelSummary,
    /// System load when the run started. Other work skews times and hardware use.
    pub load_average: f64,
    /// The Mac before the model was loaded, over [`IDLE_WINDOW`].
    pub idle: Option<Work>,
    pub cold: Option<Cold>,
    pub warm: Option<Warm>,
    pub streaming: Option<Vec<StreamedFixture>>,
    pub stops: Option<Vec<StopTime>>,
}

/// What a stretch of work cost.
#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Work {
    pub wall_ms: f64,
    /// Seconds of speech decoded, counting repeats.
    pub audio_seconds: f64,
    pub process: Option<ProcessUsage>,
    pub hardware: Option<HardwareUse>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Cold {
    pub fixture: String,
    pub audio_seconds: f64,
    pub load_ms: f64,
    pub first_decode_ms: f64,
    pub second_decode_ms: f64,
    pub load_and_first_decode: Work,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Warm {
    pub load_ms: f64,
    pub iterations: usize,
    pub decodes: Work,
    /// Memory once everything in this mode has run.
    pub process: Option<ProcessUsage>,
    pub fixtures: Vec<WarmFixture>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WarmFixture {
    pub fixture: String,
    /// Speech left after voice detection, which is what the model hears.
    pub audio_seconds: f64,
    pub vad_ms: f64,
    pub first_decode_ms: f64,
    pub decode_ms: Vec<f64>,
    /// 1 when every warm decode returned the same text.
    pub distinct_transcripts: usize,
    pub has_intended_text: bool,
    pub paths: Vec<PathScore>,
    /// The same clip with the developer words given to the decoder itself.
    pub decoder_vocabulary: Option<DecoderVocabulary>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DecoderVocabulary {
    pub decode_ms: f64,
    pub errors: Errors,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PathScore {
    pub path: &'static str,
    pub failed: bool,
    pub errors: Errors,
    pub transform_us: f64,
    pub stages: Vec<StageCost>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StageCost {
    pub stage: &'static str,
    pub changed: bool,
    pub median_us: f64,
}

/// Word errors under three readings of "correct".
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Errors {
    /// Against what was said, ignoring case, punctuation and number style.
    pub spoken: usize,
    pub spoken_words: usize,
    /// Against what the speaker wanted written, ignoring the same things.
    pub intended: usize,
    pub intended_words: usize,
    /// Against the intended text exactly as written.
    pub written: usize,
    pub written_words: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamedFixture {
    pub fixture: String,
    pub audio_seconds: f64,
    pub stability: Stability,
    pub work: Work,
}

/// One dictation, stopped in the middle of whatever was being said.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StopTime {
    pub dictation_seconds: f64,
    /// For a decode still running, and for those started then.
    pub stop_ms: f64,
    /// Speech those had to decode, of all there was.
    pub decoded_seconds: f64,
    pub speech_seconds: f64,
    pub whole_clip_ms: f64,
}

struct Fixture {
    name: String,
    spoken: String,
    intended: Option<String>,
    samples: Vec<f32>,
}

impl Fixture {
    fn audio_ms(&self) -> f64 {
        self.samples.len() as f64 / SAMPLES_PER_MS
    }

    fn score(&self, text: &str) -> Errors {
        let intended = self.intended.as_deref().unwrap_or(&self.spoken);
        let (spoken_errors, spoken_words) =
            crate::benchmark::normalized_word_errors(&self.spoken, text);
        let (intended_errors, intended_words) =
            crate::benchmark::normalized_word_errors(intended, text);
        let written: Vec<&str> = intended.split_whitespace().collect();
        Errors {
            spoken: spoken_errors,
            spoken_words,
            intended: intended_errors,
            intended_words,
            written: edit_distance(&written, &text.split_whitespace().collect::<Vec<_>>()),
            written_words: written.len(),
        }
    }
}

fn edit_distance(reference: &[&str], text: &[&str]) -> usize {
    let mut row: Vec<usize> = (0..=text.len()).collect();
    for (index, left) in reference.iter().enumerate() {
        let mut diagonal = std::mem::replace(&mut row[0], index + 1);
        for (at, right) in text.iter().enumerate() {
            let edits = (diagonal + usize::from(left != right))
                .min(row[at] + 1)
                .min(row[at + 1] + 1);
            diagonal = std::mem::replace(&mut row[at + 1], edits);
        }
    }
    row[text.len()]
}

fn median(values: &[f64]) -> Option<f64> {
    let mut values = values.to_vec();
    values.sort_by(f64::total_cmp);
    let middle = values.len() / 2;
    match values.len() {
        0 => None,
        count if count % 2 == 0 => Some((values[middle - 1] + values[middle]) / 2.0),
        _ => Some(values[middle]),
    }
}

fn elapsed_ms(started: Instant) -> f64 {
    started.elapsed().as_secs_f64() * 1_000.0
}

fn load_fixtures(audio_dir: &Path) -> Result<Vec<Fixture>, String> {
    let mut paths: Vec<PathBuf> = std::fs::read_dir(audio_dir)
        .map_err(|error| format!("could not read the fixture folder: {}", error.kind()))?
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path.extension().is_some_and(|extension| extension == "wav"))
        .collect();
    paths.sort();
    if paths.is_empty() {
        return Err("the fixture folder has no WAV files".to_string());
    }
    let stem = |path: &Path| {
        path.file_stem()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned()
    };
    let bundled = paths
        .iter()
        .all(|path| BUNDLED_IDS.contains(&stem(path).as_str()));
    paths
        .iter()
        .enumerate()
        .map(|(index, path)| {
            let name = if bundled {
                stem(path)
            } else {
                format!("fixture-{}", index + 1)
            };
            let bytes = std::fs::read(path)
                .map_err(|error| format!("could not read {name}: {}", error.kind()))?;
            let samples = transcriber::parse_wav_to_samples(&bytes)
                .map_err(|_| format!("{name} is not 16 kHz mono 16-bit PCM"))?;
            let spoken = std::fs::read_to_string(path.with_extension("txt"))
                .map_err(|_| format!("{name} has no reference text"))?;
            Ok(Fixture {
                spoken,
                intended: std::fs::read_to_string(path.with_extension("intended.txt")).ok(),
                samples,
                name,
            })
        })
        .collect()
}

/// The named clip. Without a name, "medium" if the folder has it, else the first.
fn cold_fixture<'a>(fixtures: &'a [Fixture], name: Option<&str>) -> Result<&'a Fixture, String> {
    let named = |name: &str| fixtures.iter().find(|fixture| fixture.name == name);
    match name {
        Some(name) => named(name).ok_or_else(|| format!("there is no fixture named {name}")),
        None => named("medium")
            .or(fixtures.first())
            .ok_or_else(|| "there are no fixtures".to_string()),
    }
}

/// Voice detection as at Stop: the model only hears what is left.
fn speech_only(fixture: &Fixture) -> Result<Vec<f32>, String> {
    let model = crate::vad::vad_model_path()
        .filter(|path| path.exists())
        .ok_or("the voice detection model is not installed")?;
    match crate::vad::filter_speech(&model.to_string_lossy(), &fixture.samples, VAD_THRESHOLD)? {
        crate::vad::VadResult::Speech(samples) => Ok(samples),
        crate::vad::VadResult::NoSpeech => Err(format!("no speech found in {}", fixture.name)),
    }
}

/// One way from recognized to delivered text.
struct TextPath {
    name: &'static str,
    stages: TranscriptStageConfig,
    vocabulary: bool,
}

/// The stages the app itself picks for these settings.
fn stages(change: impl FnOnce(&mut crate::state::DictationState)) -> TranscriptStageConfig {
    let mut global = crate::state::DictationState::default();
    change(&mut global);
    crate::dictation_context::resolve(crate::dictation_context::ResolverInputs {
        bundle_id: None,
        global: &global,
        prompt: None,
        correction_matcher: None,
        ide_context_index: None,
        vocabulary_version: 0,
    })
    .transformations
    .stage_config()
}

/// The homophone tier is not here: the app never lets it generate for dictation.
fn text_paths() -> Vec<TextPath> {
    let defaults = stages(|_| {});
    let path = |name, stages, vocabulary| TextPath {
        name,
        stages,
        vocabulary,
    };
    vec![
        path(
            "recognized",
            TranscriptStageConfig {
                cleanup_enabled: false,
                smart_correction_enabled: false,
                homophone_context_enabled: false,
                smart_formatting_enabled: false,
                spoken_structure_policy: crate::spoken_structure::SpokenStructurePolicy::Off,
                spoken_numbers_enabled: false,
                ide_context_enabled: false,
                cli_command_enabled: false,
                ..defaults
            },
            false,
        ),
        path("default", defaults, false),
        path("default+vocabulary", defaults, true),
        path(
            "technical+vocabulary",
            TranscriptStageConfig {
                text_register: crate::state::TextRegister::Technical,
                ..defaults
            },
            true,
        ),
        path(
            "cleanup+vocabulary",
            stages(|global| global.cleanup_enabled = true),
            true,
        ),
        path(
            "everything",
            stages(|global| {
                global.cleanup_enabled = true;
                global.smart_formatting_enabled = true;
                global.voice_commands_enabled = true;
            }),
            true,
        ),
    ]
}

fn developer_words() -> Vec<String> {
    crate::vocab::builtin_terms_prompt()
        .split_whitespace()
        .map(str::to_string)
        .collect()
}

struct TextPaths {
    paths: Vec<TextPath>,
    matcher: Arc<CorrectionMatcher>,
}

impl TextPaths {
    fn new() -> Self {
        Self {
            paths: text_paths(),
            matcher: Arc::new(CorrectionMatcher::build(
                &developer_words(),
                &[],
                crate::state::DictationState::default().correction_fuzzy,
                true,
            )),
        }
    }

    fn score(&self, fixture: &Fixture, recognized: &str) -> Vec<PathScore> {
        self.paths
            .iter()
            .map(|path| self.score_one(path, fixture, recognized))
            .collect()
    }

    fn score_one(&self, path: &TextPath, fixture: &Fixture, recognized: &str) -> PathScore {
        let context = TranscriptContext {
            session_id: 0,
            source: TranscriptSource::Live,
            context_handle: None,
            cli_formatting_mode: crate::cli_command::CliFormattingMode::Auto,
            stages: path.stages,
        };
        let mut totals = Vec::with_capacity(TRANSFORM_RUNS);
        let mut last = None;
        let mut stage_us: Vec<Vec<f64>> = Vec::new();
        for _ in 0..TRANSFORM_RUNS {
            let resources = TranscriptTransformResources {
                correction_matcher: path.vocabulary.then(|| self.matcher.clone()),
                cli_lexicon: CliLexicon::from_context(None, &[]),
                ..TranscriptTransformResources::empty()
            };
            let input = recognized.to_string();
            let started = Instant::now();
            let Ok(output) = transform_transcript(input, &context, resources) else {
                break;
            };
            totals.push(started.elapsed().as_secs_f64() * 1e6);
            stage_us.resize(output.stages.len(), Vec::new());
            for (runs, stage) in stage_us.iter_mut().zip(&output.stages) {
                runs.push(stage.duration_us as f64);
            }
            last = Some(output);
        }
        // The app delivers the recognized text when a required stage fails.
        let text = last.as_ref().map_or(recognized, |output| &output.text);
        PathScore {
            path: path.name,
            failed: last.is_none(),
            errors: fixture.score(text),
            transform_us: median(&totals).unwrap_or(0.0),
            stages: last.as_ref().map_or_else(Vec::new, |output| {
                output
                    .stages
                    .iter()
                    .zip(&stage_us)
                    .filter(|(stage, _)| {
                        stage.outcome != crate::transcript_transform::StageOutcome::Skipped
                    })
                    .map(|(stage, runs)| StageCost {
                        stage: stage.stage,
                        changed: stage.changed,
                        median_us: median(runs).unwrap_or(0.0),
                    })
                    .collect()
            }),
        }
    }
}

fn measure<T>(
    meter: &mut dyn HardwareMeter,
    audio_seconds: f64,
    work: impl FnOnce() -> Result<T, String>,
) -> Result<(T, Work), String> {
    let before = usage::read();
    meter.start();
    let started = Instant::now();
    let value = work()?;
    let wall_ms = elapsed_ms(started);
    let hardware = meter.stop();
    let process = usage::read()
        .zip(before)
        .map(|(after, before)| after.since(before));
    Ok((
        value,
        Work {
            wall_ms,
            audio_seconds,
            process,
            hardware,
        },
    ))
}

pub fn models() -> Vec<ModelSummary> {
    model_runtime::MODEL_DEFINITIONS
        .iter()
        .map(|definition| ModelSummary {
            model_name: definition.model_name,
            label: definition.label,
            backend: definition.backend.as_str(),
            accelerator: definition.accelerator,
            supported: model_runtime::model_supported(definition),
            installed: model_runtime::model_installed(definition.model_name),
        })
        .collect()
}

fn run_cold(
    options: &Options,
    fixtures: &[Fixture],
    backend: &mut dyn TranscriptionBackend,
    meter: &mut dyn HardwareMeter,
) -> Result<Cold, String> {
    let fixture = cold_fixture(fixtures, options.cold_fixture.as_deref())?;
    let samples = speech_only(fixture)?;
    let audio_seconds = samples.len() as f64 / SAMPLES_PER_MS / 1_000.0;
    let ((load_ms, first_decode_ms), work) = measure(meter, audio_seconds, || {
        let started = Instant::now();
        backend.load_model(&options.model)?;
        let load_ms = elapsed_ms(started);
        let started = Instant::now();
        backend.transcribe(&samples, "en", None, true)?;
        Ok((load_ms, elapsed_ms(started)))
    })?;
    let started = Instant::now();
    backend.transcribe(&samples, "en", None, true)?;
    Ok(Cold {
        fixture: fixture.name.clone(),
        audio_seconds,
        load_ms,
        first_decode_ms,
        second_decode_ms: elapsed_ms(started),
        load_and_first_decode: work,
    })
}

/// The most common transcript, the earliest one on a tie.
fn usual(transcripts: &[String]) -> &str {
    let count = |text: &String| transcripts.iter().filter(|other| *other == text).count();
    let mut best = &transcripts[0];
    for transcript in transcripts {
        if count(transcript) > count(best) {
            best = transcript;
        }
    }
    best
}

fn run_warm(
    options: &Options,
    fixtures: &[Fixture],
    backend: &mut dyn TranscriptionBackend,
    meter: &mut dyn HardwareMeter,
) -> Result<Warm, String> {
    struct Heard {
        samples: Vec<f32>,
        vad_ms: f64,
        first_decode_ms: f64,
        decode_ms: Vec<f64>,
        transcripts: Vec<String>,
    }
    let started = Instant::now();
    backend.load_model(&options.model)?;
    let load_ms = elapsed_ms(started);
    let mut heard = fixtures
        .iter()
        .map(|fixture| {
            let started = Instant::now();
            let samples = speech_only(fixture)?;
            let vad_ms = elapsed_ms(started);
            let started = Instant::now();
            backend.transcribe(&samples, "en", None, true)?;
            Ok(Heard {
                samples,
                vad_ms,
                first_decode_ms: elapsed_ms(started),
                decode_ms: Vec::new(),
                transcripts: Vec::new(),
            })
        })
        .collect::<Result<Vec<_>, String>>()?;
    let seconds = |samples: &[f32]| samples.len() as f64 / SAMPLES_PER_MS / 1_000.0;
    let audio_seconds =
        options.iterations as f64 * heard.iter().map(|clip| seconds(&clip.samples)).sum::<f64>();
    // Whole passes over the corpus, so slow drift does not land on one clip.
    let ((), decodes) = measure(meter, audio_seconds, || {
        for _ in 0..options.iterations {
            for clip in &mut heard {
                let started = Instant::now();
                let text = backend.transcribe(&clip.samples, "en", None, true)?;
                clip.decode_ms.push(elapsed_ms(started));
                clip.transcripts.push(text);
            }
        }
        Ok(())
    })?;
    let process = usage::read();

    let takes_words = transcriber::is_coreml_model(&options.model)
        || model_runtime::model_definition(&options.model)?
            .capabilities
            .initial_prompts;
    let prompt = crate::vocab::builtin_terms_prompt();
    if takes_words {
        backend.set_vocabulary(&developer_words());
    }
    let paths = TextPaths::new();
    let fixtures = fixtures
        .iter()
        .zip(heard)
        .map(|(fixture, clip)| {
            let decoder_vocabulary = takes_words
                .then(|| {
                    let started = Instant::now();
                    let text = backend.transcribe(&clip.samples, "en", Some(&prompt), true)?;
                    Ok::<_, String>(DecoderVocabulary {
                        decode_ms: elapsed_ms(started),
                        errors: fixture.score(&text),
                    })
                })
                .transpose()?;
            let distinct: std::collections::HashSet<&String> = clip.transcripts.iter().collect();
            Ok(WarmFixture {
                fixture: fixture.name.clone(),
                audio_seconds: seconds(&clip.samples),
                vad_ms: clip.vad_ms,
                first_decode_ms: clip.first_decode_ms,
                distinct_transcripts: distinct.len(),
                has_intended_text: fixture.intended.is_some(),
                paths: paths.score(fixture, usual(&clip.transcripts)),
                decoder_vocabulary,
                decode_ms: clip.decode_ms,
            })
        })
        .collect::<Result<Vec<_>, String>>()?;
    Ok(Warm {
        load_ms,
        iterations: options.iterations,
        decodes,
        process,
        fixtures,
    })
}

fn schedule(model: &str) -> ReplaySchedule {
    let whisper = transcriber::whisper::supports_live_preview(model);
    let shared = model_runtime::stop_strategy(model) == Some(StopStrategy::Overlap);
    let interval = if whisper {
        live::WHISPER_PARTIAL_INTERVAL
    } else {
        live::PARTIAL_INTERVAL
    };
    ReplaySchedule {
        interval_ms: interval.as_secs_f64() * 1_000.0,
        window_samples: if whisper {
            live::WHISPER_PARTIAL_WINDOW_SAMPLES
        } else if shared {
            live::SHARED_PARTIAL_WINDOW_SAMPLES
        } else {
            live::PARTIAL_WINDOW_SAMPLES
        },
        min_samples: live::PARTIAL_MIN_SAMPLES,
        idle_per_decode: if shared {
            f64::from(live::IDLE_PER_SHARED_DECODE)
        } else {
            0.0
        },
    }
}

/// Live words for one clip, decoded back to back instead of in real time.
fn replay(
    fixture: &Fixture,
    schedule: ReplaySchedule,
    mut decode: impl FnMut(&[f32]) -> Result<String, String>,
) -> (StabilityMeter, usize) {
    let mut replay = Replay::new(schedule, fixture.samples.len());
    let mut meter = StabilityMeter::default();
    while let Some(tick) = replay.next() {
        let Tick { start, end, .. } = tick;
        let started = Instant::now();
        let decoded = decode(&fixture.samples[start..end]);
        let took_ms = elapsed_ms(started);
        replay.decoded(tick, took_ms);
        meter.push(tick, took_ms, decoded);
    }
    (meter, replay.skipped)
}

fn run_streaming(
    options: &Options,
    fixtures: &[Fixture],
    backend: &mut dyn TranscriptionBackend,
    meter: &mut dyn HardwareMeter,
) -> Result<Vec<StreamedFixture>, String> {
    if !transcriber::supports_live_words(&options.model) {
        return Err("this model does not show live words".to_string());
    }
    let schedule = schedule(&options.model);
    backend.load_model(&options.model)?;
    // Whisper's live words use a second copy of the model on the CPU.
    let mut whisper = transcriber::whisper::supports_live_preview(&options.model)
        .then(|| WhisperPreviewBackend::load(&options.model))
        .transpose()?;
    let mut decode = |backend: &mut dyn TranscriptionBackend, window: &[f32]| match &mut whisper {
        Some(preview) => {
            let deadline = Instant::now() + live::WHISPER_PARTIAL_DEADLINE;
            preview.transcribe(window, "en", None, true, || Instant::now() >= deadline)
        }
        None => {
            backend.transcribe_preview(window, "en", None, true, PreviewPass::SyntheticDiagnostic)
        }
    };
    if let Some(fixture) = fixtures.first() {
        let end = fixture.samples.len().min(schedule.window_samples);
        let _ = decode(backend, &fixture.samples[..end]);
    }
    fixtures
        .iter()
        .map(|fixture| {
            let audio_seconds = fixture.audio_ms() / 1_000.0;
            let ((stability, skipped), work) = measure(meter, audio_seconds, || {
                Ok(replay(fixture, schedule, |window| decode(backend, window)))
            })?;
            let finished = backend.transcribe(&speech_only(fixture)?, "en", None, true)?;
            Ok(StreamedFixture {
                fixture: fixture.name.clone(),
                audio_seconds,
                stability: stability.finish(&finished, skipped, fixture.audio_ms()),
                work,
            })
        })
        .collect()
}

/// Where to stop, in seconds: often, because how much is left depends on what was
/// just said.
fn stop_places(length: usize) -> impl Iterator<Item = usize> {
    (1..)
        .map(|step| step * 5 * SAMPLES_PER_SECOND)
        .skip(1)
        .take_while(move |end| *end <= length.min(120 * SAMPLES_PER_SECOND))
}

/// Dictate all clips as one and stop again and again on the way, with the app's
/// default settings.
fn run_stops(
    options: &Options,
    fixtures: &[Fixture],
    backend: &mut dyn TranscriptionBackend,
) -> Result<Vec<StopTime>, String> {
    use live::stop_replay::{hear, replay, Remembered, TimedModel};
    let vad = crate::vad::vad_model_path()
        .filter(|path| path.exists())
        .ok_or("the voice detection model is not installed")?;
    let global = crate::state::DictationState {
        model_name: options.model.clone(),
        ..Default::default()
    };
    let settings = crate::dictation_context::resolve(crate::dictation_context::ResolverInputs {
        bundle_id: None,
        global: &global,
        prompt: None,
        correction_matcher: None,
        ide_context_index: None,
        vocabulary_version: 0,
    })
    .transcription
    .clone();
    let speech: Vec<f32> = fixtures
        .iter()
        .flat_map(|fixture| fixture.samples.iter().copied())
        .collect();
    backend.load_model(&options.model)?;
    // The first decodes of a process are slower.
    for end in [5, 20] {
        backend.transcribe(
            &speech[..speech.len().min(end * SAMPLES_PER_SECOND)],
            "auto",
            None,
            true,
        )?;
    }
    let mut model = Remembered::new(backend);
    let seconds = |samples: usize| samples as f64 / SAMPLES_PER_SECOND as f64;
    stop_places(speech.len())
        .map(|end| {
            let raw = &speech[..end];
            let heard = hear(&vad, raw).ok_or("no speech found")?;
            let stopped = replay(&mut model, &settings, raw, &heard, false)?;
            let kept: Vec<f32> = heard
                .bounds
                .iter()
                .flat_map(|&(start, end)| &raw[start..end])
                .copied()
                .collect();
            Ok(StopTime {
                dictation_seconds: seconds(end),
                stop_ms: stopped.wait_ms + stopped.decode_ms,
                decoded_seconds: seconds(stopped.decoded),
                speech_seconds: seconds(stopped.kept),
                whole_clip_ms: model.decode(&kept)?.1,
            })
        })
        .collect()
}

fn load_average() -> f64 {
    let mut averages = [0.0_f64; 3];
    // SAFETY: the buffer holds the three values asked for.
    unsafe { libc::getloadavg(averages.as_mut_ptr(), 3) };
    averages[0]
}

pub fn run(options: &Options, meter: &mut dyn HardwareMeter) -> Result<Report, String> {
    let load_average = load_average();
    if options.iterations == 0 {
        return Err("at least one iteration is needed".to_string());
    }
    let model = models()
        .into_iter()
        .find(|model| model.model_name == options.model)
        .ok_or_else(|| format!("unknown model {}", options.model))?;
    if !model.supported || !model.installed {
        return Err(format!("{} is not installed", options.model));
    }
    let fixtures = load_fixtures(&options.audio_dir)?;
    let ((), idle) = measure(meter, 0.0, || {
        std::thread::sleep(IDLE_WINDOW);
        Ok(())
    })?;
    let mut backend = model_runtime::create_backend(&options.model)?;
    let mut report = Report {
        schema_version: REPORT_VERSION,
        app_version: env!("CARGO_PKG_VERSION"),
        mode: options.mode,
        model,
        load_average,
        idle: Some(idle),
        cold: None,
        warm: None,
        streaming: None,
        stops: None,
    };
    let backend = backend.as_mut();
    match options.mode {
        Mode::Cold => report.cold = Some(run_cold(options, &fixtures, backend, meter)?),
        Mode::Warm => report.warm = Some(run_warm(options, &fixtures, backend, meter)?),
        Mode::Streaming => {
            report.streaming = Some(run_streaming(options, &fixtures, backend, meter)?)
        }
        Mode::Stop => report.stops = Some(run_stops(options, &fixtures, backend)?),
    }
    backend.reset();
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(spoken: &str, intended: Option<&str>) -> Fixture {
        Fixture {
            name: "clip".to_string(),
            spoken: spoken.to_string(),
            intended: intended.map(str::to_string),
            samples: vec![0.0; 16_000 * 3],
        }
    }

    fn bundled_dir() -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../bench/audio")
    }

    fn path<'a>(scores: &'a [PathScore], name: &str) -> &'a PathScore {
        scores.iter().find(|score| score.path == name).unwrap()
    }

    #[test]
    fn bundled_corpus_loads_with_names_and_other_folders_are_numbered() {
        let fixtures = load_fixtures(&bundled_dir()).unwrap();
        let names: Vec<&str> = fixtures.iter().map(|clip| clip.name.as_str()).collect();
        assert_eq!(names, BUNDLED_IDS);
        assert!(fixtures.iter().any(|clip| clip.intended.is_some()));

        let folder = tempfile::tempdir().unwrap();
        std::fs::copy(
            bundled_dir().join("short.wav"),
            folder.path().join("salary talk.wav"),
        )
        .unwrap();
        let missing = load_fixtures(folder.path()).err().unwrap();
        assert_eq!(missing, "fixture-1 has no reference text");
        std::fs::write(folder.path().join("salary talk.txt"), "words").unwrap();
        assert_eq!(load_fixtures(folder.path()).unwrap()[0].name, "fixture-1");

        // A copied folder of bundled clips keeps their names, so there is no
        // "fixture-1" in it.
        let some = tempfile::tempdir().unwrap();
        for file in ["short.wav", "short.txt"] {
            std::fs::copy(bundled_dir().join(file), some.path().join(file)).unwrap();
        }
        let some = load_fixtures(some.path()).unwrap();
        assert_eq!(cold_fixture(&some, None).unwrap().name, "short");
        assert_eq!(cold_fixture(&fixtures, None).unwrap().name, "medium");
        assert!(cold_fixture(&some, Some("medium")).is_err());
    }

    #[test]
    fn the_three_error_counts_answer_different_questions() {
        let clip = fixture(
            "bind port eight zero eight zero, um, now",
            Some("Bind port 8080 now."),
        );
        let verbatim = clip.score("bind port eight zero eight zero um now");
        assert_eq!(verbatim.spoken, 0);
        assert!(verbatim.intended > 0 && verbatim.written > 0);
        let written = clip.score("Bind port 8080 now.");
        assert_eq!((written.intended, written.written), (0, 0));
        assert!(written.spoken > 0);
        assert_eq!(clip.score("bind port 8080 now").written, 2);
    }

    #[test]
    fn recognized_path_changes_nothing_and_the_others_run_their_stages() {
        let clip = fixture("um call use effect", Some("Call useEffect"));
        let scores = TextPaths::new().score(&clip, "um call use effect");
        assert!(scores.iter().all(|score| !score.failed));
        assert!(path(&scores, "recognized").stages.is_empty());
        assert_eq!(
            path(&scores, "recognized").errors,
            clip.score("um call use effect")
        );
        // The default has no vocabulary, so only the vocabulary paths fix the term.
        let written = |name: &str| path(&scores, name).errors.written;
        assert_eq!(written("default"), written("recognized"));
        assert!(written("default+vocabulary") < written("default"));
        assert_eq!(written("cleanup+vocabulary"), 0);
        assert!(path(&scores, "everything").stages.len() > path(&scores, "default").stages.len());
    }

    #[test]
    fn usual_transcript_is_the_most_common_one() {
        let texts = |values: &[&str]| values.iter().map(|v| v.to_string()).collect::<Vec<_>>();
        assert_eq!(usual(&texts(&["a", "b", "b"])), "b");
        assert_eq!(usual(&texts(&["a", "b"])), "a");
    }

    #[test]
    fn replay_feeds_the_trailing_window_and_records_each_decode() {
        let clip = Fixture {
            samples: vec![0.0; 16_000 * 9],
            ..fixture("one two", None)
        };
        let mut windows = Vec::new();
        let (meter, skipped) = replay(&clip, schedule("tiny.en"), |window| {
            windows.push(window.len());
            Ok("one two".to_string())
        });
        assert_eq!(windows, [24_000, 48_000, 72_000, 96_000, 96_000]);
        assert_eq!(skipped, 0);
        assert_eq!(meter.finish("one two", skipped, 9_000.0).rewritten_words, 0);
    }

    #[test]
    fn dictations_are_stopped_every_five_seconds() {
        let seconds = |length: usize| -> Vec<usize> {
            stop_places(length * SAMPLES_PER_SECOND)
                .map(|end| end / SAMPLES_PER_SECOND)
                .collect()
        };
        assert_eq!(seconds(24), [10, 15, 20]);
        assert_eq!(seconds(500).last(), Some(&120));
    }

    #[test]
    fn report_has_no_text() {
        struct NoCounters;
        impl HardwareMeter for NoCounters {
            fn start(&mut self) {}
            fn stop(&mut self) -> Option<HardwareUse> {
                None
            }
        }
        let clip = fixture("confidential salary", None);
        let (scores, work) = measure(&mut NoCounters, 1.0, || {
            Ok(TextPaths::new().score(&clip, "confidential celery"))
        })
        .unwrap();
        let mut meter = StabilityMeter::default();
        let tick = Tick {
            start: 0,
            end: 16_000,
            at_ms: 1_000.0,
        };
        meter.push(tick, 1.0, Ok("confidential celery".to_string()));
        let json = serde_json::to_string(&(
            scores,
            work,
            meter.finish("confidential salary", 0, 1_000.0),
        ))
        .unwrap();
        for word in ["confidential", "salary", "celery"] {
            assert!(!json.contains(word));
        }
    }

    #[test]
    fn a_model_that_is_not_installed_is_refused() {
        struct Unused;
        impl HardwareMeter for Unused {
            fn start(&mut self) {
                panic!("nothing may be measured");
            }
            fn stop(&mut self) -> Option<HardwareUse> {
                None
            }
        }
        let options = Options {
            mode: Mode::Warm,
            model: "no-such-model".to_string(),
            audio_dir: bundled_dir(),
            iterations: 1,
            cold_fixture: None,
        };
        assert!(run(&options, &mut Unused).is_err());
    }
}
