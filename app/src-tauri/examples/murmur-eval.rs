use std::path::PathBuf;

use ui_lib::evaluation::{self, personal_aliases, EvaluationTier, RunOptions};

fn usage() -> &'static str {
    "Usage: cargo run --example murmur-eval -- <deterministic|hardware> [--fixtures DIR] [--output FILE] [--workspace-root DIR] [--machine-label LABEL]\n       cargo run --release --example murmur-eval -- personal-aliases [OUTPUT_FILE]"
}

fn main() {
    if let Err(error) = run() {
        eprintln!("murmur-eval: {error}");
        std::process::exit(1);
    }
}

fn run() -> Result<(), String> {
    let mut args = std::env::args().skip(1);
    let tier = match args.next().as_deref() {
        Some("deterministic") => EvaluationTier::Deterministic,
        Some("hardware") => EvaluationTier::Hardware,
        Some("personal-aliases") => return personal_aliases(args.next().map(PathBuf::from)),
        Some("--help" | "-h") => {
            println!("{}", usage());
            return Ok(());
        }
        _ => return Err(usage().to_string()),
    };

    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let mut fixtures = manifest_dir.join("eval/fixtures").join(tier.as_str());
    let mut output = manifest_dir
        .join("target/murmur-eval")
        .join(format!("{}-report.json", tier.as_str()));
    let mut workspace_root = manifest_dir.join("../..");
    let mut machine_label = "local-machine".to_string();

    while let Some(flag) = args.next() {
        let value = args
            .next()
            .ok_or_else(|| format!("missing value for {flag}; {}", usage()))?;
        match flag.as_str() {
            "--fixtures" => fixtures = PathBuf::from(value),
            "--output" => output = PathBuf::from(value),
            "--workspace-root" => workspace_root = PathBuf::from(value),
            "--machine-label" => machine_label = value,
            _ => return Err(format!("unknown option '{flag}'; {}", usage())),
        }
    }

    let report = evaluation::run(&RunOptions {
        tier,
        fixtures_dir: fixtures,
        workspace_root,
        machine_label,
    })?;
    evaluation::write_report(&report, &output)?;
    println!(
        "murmur-eval {}: {} passed, {} failed, {} skipped; report {}",
        tier.as_str(),
        report.summary.passed,
        report.summary.failed,
        report.summary.skipped,
        output.display()
    );
    if report.summary.failed > 0 {
        return Err("evaluation failures were reported".to_string());
    }
    Ok(())
}

/// Held-out comparison for `MURMUR_EXPERIMENT_PERSONAL_ALIASES`.
fn personal_aliases(output: Option<PathBuf>) -> Result<(), String> {
    let corpus = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("eval/personal-aliases/v1.json");
    let report = personal_aliases::run(&corpus, 200)?;
    println!(
        "{} spellings learned from {} training edits",
        report.learned.len(),
        report.training_edits
    );
    println!("arm                  corrected  false  word errors  p50 us  p95 us  build us  bytes");
    for (name, arm) in [
        ("no saved spellings", &report.no_saved_spellings),
        ("unchanged", &report.unchanged),
        ("experiment", &report.experiment),
    ] {
        let tally = |tally: personal_aliases::Tally| format!("{}/{}", tally.count, tally.total);
        let cost = &arm.cost;
        println!(
            "{name:<20} {:>9} {:>6} {:>12} {:>7.1} {:>7.1} {:>9.0} {:>6}",
            tally(arm.corrected),
            tally(arm.false_corrections),
            tally(arm.word_errors),
            cost.transform_p50_us.unwrap_or_default(),
            cost.transform_p95_us.unwrap_or_default(),
            cost.build_p50_us.unwrap_or_default(),
            cost.matcher_bytes.unwrap_or_default(),
        );
    }
    if let Some(output) = output {
        let json = serde_json::to_string_pretty(&report).map_err(|error| error.to_string())?;
        std::fs::write(&output, json)
            .map_err(|error| format!("Could not write {}: {error}", output.display()))?;
    }
    Ok(())
}
