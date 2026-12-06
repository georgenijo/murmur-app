// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    ui_lib::launch::process_start();
    if let Some(exit_code) = ui_lib::run_audio_decode_worker_if_requested() {
        std::process::exit(exit_code);
    }
    if let Some(exit_code) = ui_lib::meeting_diarization::run_cli_if_requested() {
        std::process::exit(exit_code);
    }
    if let Some(exit_code) = ui_lib::coreml_installer::run_cli_if_requested() {
        std::process::exit(exit_code);
    }
    if let Some(exit_code) = ui_lib::capture_agent_probe::run_cli_if_requested() {
        std::process::exit(exit_code);
    }
    if let Some(exit_code) = ui_lib::capture_helper_probe::run_cli_if_requested() {
        std::process::exit(exit_code);
    }
    ui_lib::run()
}
