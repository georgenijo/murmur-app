//! Measure one installed model in one mode and print the report as JSON.
//! `scripts/murmur_pipeline_compare.py` runs this once per model and mode.

mod hardware;

use std::path::PathBuf;

use ui_lib::pipeline_comparison::{models, run, Mode, Options};

const USAGE: &str = "Usage: pipeline_compare models | pipeline_compare <cold|warm|streaming|stop> \
--model NAME [--audio-dir DIR] [--iterations N] [--cold-fixture NAME]";

fn options(mode: Mode, mut args: impl Iterator<Item = String>) -> Result<Options, String> {
    let mut options = Options {
        mode,
        model: String::new(),
        audio_dir: PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../../bench/audio")),
        iterations: 5,
        cold_fixture: None,
    };
    while let Some(flag) = args.next() {
        let value = args.next().ok_or(USAGE)?;
        match flag.as_str() {
            "--model" => options.model = value,
            "--audio-dir" => options.audio_dir = PathBuf::from(value),
            "--iterations" => options.iterations = value.parse().map_err(|_| USAGE)?,
            "--cold-fixture" => options.cold_fixture = Some(value),
            _ => return Err(USAGE.to_string()),
        }
    }
    Ok(options)
}

fn main() -> Result<(), String> {
    let mut args = std::env::args().skip(1);
    let mode = match args.next().as_deref() {
        Some("models") => {
            let json = serde_json::to_string(&models()).map_err(|error| error.to_string())?;
            println!("{json}");
            return Ok(());
        }
        Some("cold") => Mode::Cold,
        Some("warm") => Mode::Warm,
        Some("streaming") => Mode::Streaming,
        Some("stop") => Mode::Stop,
        _ => return Err(USAGE.to_string()),
    };
    let report = run(&options(mode, args)?, &mut hardware::SystemCounters::new())?;
    println!(
        "{}",
        serde_json::to_string(&report).map_err(|error| error.to_string())?
    );
    Ok(())
}
