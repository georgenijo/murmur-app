//! Developer vocabulary benchmark. See `bench/README.md`.
//!
//! `score` is deterministic and needs no model. `capture` re-records what the
//! installed engines hear when macOS voices read the corpus.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::Command;

use ui_lib::developer_vocabulary_eval::{
    inputs_sha256, measure, render_markdown, run, Baseline, Captures, Corpus, Lane, VERSION,
};
#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
use ui_lib::transcriber::CoreMlBackend;
use ui_lib::transcriber::{parse_wav_to_samples, ParakeetBackend, TranscriptionBackend};

const USAGE: &str = "Usage: cargo run --example vocab-bench -- \
    score [--set heldout] [--output DIR] [--write-baseline] | \
    capture [--set heldout] [--voices Samantha,Daniel,Karen] [--models ID,ID]";
const DEFAULT_VOICES: &str = "Samantha,Daniel,Karen";
const DEFAULT_MODELS: &str = "parakeet-ultra-coreml,parakeet-tdt-0.6b-v3-coreml";

fn main() {
    if let Err(error) = dispatch() {
        eprintln!("vocab-bench: {error}");
        std::process::exit(1);
    }
}

fn dispatch() -> Result<(), String> {
    let mut args = std::env::args().skip(1);
    let command = args.next().ok_or(USAGE)?;
    let manifest_dir = Path::new(env!("CARGO_MANIFEST_DIR"));
    let bench = manifest_dir.join("../../bench");
    let mut output = manifest_dir.join("target/vocab-bench");
    let mut write_baseline = false;
    let mut set = "developer-vocabulary".to_string();
    let mut voices = DEFAULT_VOICES.to_string();
    let mut models = DEFAULT_MODELS.to_string();
    while let Some(flag) = args.next() {
        let mut value = || args.next().ok_or(format!("missing value for {flag}"));
        match (command.as_str(), flag.as_str()) {
            ("score" | "capture", "--set") => match value()?.as_str() {
                "heldout" => set.push_str("-heldout"),
                other => return Err(format!("unknown set '{other}'")),
            },
            ("score", "--output") => output = PathBuf::from(value()?),
            ("score", "--write-baseline") => write_baseline = true,
            ("capture", "--voices") => voices = value()?,
            ("capture", "--models") => models = value()?,
            _ => return Err(format!("unknown option '{flag}'; {USAGE}")),
        }
    }
    match command.as_str() {
        "score" => score(&bench, &set, &output, write_baseline),
        "capture" => capture(&bench, &set, &voices, &models),
        "--help" | "-h" => {
            println!("{USAGE}");
            Ok(())
        }
        _ => Err(USAGE.to_string()),
    }
}

fn read(path: &Path) -> Result<String, String> {
    std::fs::read_to_string(path).map_err(|error| format!("{}: {error}", path.display()))
}

fn write(path: &Path, text: &str) -> Result<(), String> {
    std::fs::write(path, text).map_err(|error| format!("{}: {error}", path.display()))
}

fn json<T: serde::Serialize>(value: &T) -> Result<String, String> {
    serde_json::to_string_pretty(value)
        .map(|text| text + "\n")
        .map_err(|error| error.to_string())
}

fn score(bench: &Path, set: &str, output: &Path, write_baseline: bool) -> Result<(), String> {
    let corpus_json = read(&bench.join(format!("{set}.json")))?;
    let captures_json = read(&bench.join(format!("{set}-captures.json")))?;
    let baseline_path = bench.join(format!("{set}-baseline.json"));
    let corpus = Corpus::parse(&corpus_json)?;
    let captures = Captures::parse(&captures_json, &corpus)?;
    let report = run(&corpus, &captures)?;
    let inputs = inputs_sha256(&corpus_json, &captures_json);

    std::fs::create_dir_all(output).map_err(|error| error.to_string())?;
    let markdown = render_markdown(&report);
    write(&output.join("report.json"), &json(&report)?)?;
    write(&output.join("report.md"), &markdown)?;
    println!("{markdown}\n## Added time per dictation\n");
    println!(
        "| Setting | p50 | p95 | Max | Settings change |\n| --- | ---: | ---: | ---: | ---: |"
    );
    let costs = measure(&corpus, &captures, 50)?;
    for cost in &costs {
        println!(
            "| {} | {:.1} us | {:.1} us | {:.1} us | {:.2} ms |",
            cost.arm.label(),
            cost.p50_us,
            cost.p95_us,
            cost.max_us,
            cost.build_us / 1000.0
        );
    }
    write(&output.join("cost.json"), &json(&costs)?)?;
    println!("\nReport: {}", output.display());

    // The held-out set has a fixed pass mark, not a baseline.
    if set != "developer-vocabulary" {
        return Ok(());
    }

    if write_baseline {
        write(
            &baseline_path,
            &json(&Baseline::from_report(&report, inputs))?,
        )?;
        println!("Baseline written.");
        return Ok(());
    }
    let problems = Baseline::parse(&read(&baseline_path)?)?.regressions(&report, &inputs);
    if problems.is_empty() {
        println!("Baseline: no regression.");
        return Ok(());
    }
    Err(format!("worse than the baseline:\n{}", problems.join("\n")))
}

fn backend(model: &str) -> Result<Box<dyn TranscriptionBackend>, String> {
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    if ui_lib::transcriber::is_coreml_model(model) {
        return Ok(Box::new(CoreMlBackend::new()));
    }
    if model.starts_with("parakeet-tdt") && !model.ends_with("-coreml") {
        return Ok(Box::new(ParakeetBackend::new()));
    }
    Err(format!("model '{model}' cannot be captured here"))
}

fn run_tool(command: &mut Command) -> Result<(), String> {
    let status = command.status().map_err(|error| error.to_string())?;
    status
        .success()
        .then_some(())
        .ok_or_else(|| format!("{:?} failed", command.get_program()))
}

fn synthesize(directory: &Path, voice: &str, spoken: &str) -> Result<Vec<f32>, String> {
    let text = directory.join("spoken.txt");
    let aiff = directory.join("spoken.aiff");
    let wav = directory.join("spoken.wav");
    write(&text, spoken)?;
    run_tool(
        Command::new("say")
            .args(["-v", voice, "-o"])
            .arg(&aiff)
            .arg("-f")
            .arg(&text),
    )?;
    run_tool(
        Command::new("afconvert")
            .args(["-f", "WAVE", "-d", "LEI16@16000", "-c", "1"])
            .arg(&aiff)
            .arg(&wav),
    )?;
    let bytes = std::fs::read(&wav).map_err(|error| error.to_string())?;
    let samples = parse_wav_to_samples(&bytes)?;
    if samples.is_empty() {
        return Err(format!("voice '{voice}' produced no audio"));
    }
    Ok(samples)
}

fn capture(bench: &Path, set: &str, voices: &str, models: &str) -> Result<(), String> {
    let corpus = Corpus::parse(&read(&bench.join(format!("{set}.json")))?)?;
    let vocabulary = corpus.decoder_vocabulary();
    let directory = std::env::temp_dir().join(format!("vocab-bench-{}", std::process::id()));
    std::fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    let voices: Vec<&str> = voices.split(',').map(str::trim).collect();
    let mut audio = Vec::new();
    for voice in &voices {
        let clips = corpus
            .cases
            .iter()
            .map(|case| synthesize(&directory, voice, case.spoken()))
            .collect::<Result<Vec<_>, _>>()?;
        eprintln!("{voice}: {} clips", clips.len());
        audio.push(clips);
    }
    std::fs::remove_dir_all(&directory).map_err(|error| error.to_string())?;

    let mut lanes = Vec::new();
    for model in models.split(',').map(str::trim) {
        let mut backend = backend(model)?;
        backend.load_model(model)?;
        let uses_vocabulary = model.ends_with("-coreml");
        for (voice, clips) in voices.iter().zip(&audio) {
            let mut decode = |terms: &[String]| -> Result<BTreeMap<String, String>, String> {
                backend.set_vocabulary(terms);
                corpus
                    .cases
                    .iter()
                    .zip(clips)
                    .map(|(case, samples)| {
                        let text = backend.transcribe(samples, "en", None, true)?;
                        Ok((case.id.clone(), text.trim().to_string()))
                    })
                    .collect()
            };
            let plain = decode(&[])?;
            let boosted = uses_vocabulary.then(|| decode(&vocabulary)).transpose()?;
            eprintln!("{model}/{voice}: done");
            lanes.push(Lane {
                model: model.to_string(),
                voice: voice.to_string(),
                plain,
                boosted,
            });
        }
    }
    let captures = Captures {
        version: VERSION,
        speech_fingerprint: corpus.speech_fingerprint(),
        source: format!("macOS {} say, 16 kHz mono", macos_version()),
        lanes,
    };
    write(
        &bench.join(format!("{set}-captures.json")),
        &json(&captures)?,
    )?;
    println!("Captures written. Review them, then run `score`.");
    Ok(())
}

fn macos_version() -> String {
    Command::new("sw_vers")
        .arg("-productVersion")
        .output()
        .ok()
        .and_then(|output| String::from_utf8(output.stdout).ok())
        .map_or_else(
            || "unknown".to_string(),
            |version| version.trim().to_string(),
        )
}
