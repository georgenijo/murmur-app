// The Linux test build checks the shared library and its native call sites,
// while platform-gated macOS entry points leave some of those items unused.
#![cfg_attr(target_os = "linux", allow(dead_code))]

#[cfg(feature = "internal-benchmark")]
mod accuracy_corpus;
#[cfg(target_os = "macos")]
mod alloc;
// The lib's test binary counts allocations under the dictation lock (the default-build
// allocation pins): its global allocator is a counting wrapper over the app's.
#[cfg(test)]
mod alloc_probe;
#[cfg(all(test, target_os = "macos"))]
mod alloc_watch;

/// `main` hands the process to the file importer's decode worker when it was
/// started as one (`audio_decode/worker.rs`).
#[cfg(target_os = "macos")]
pub use audio_decode::worker::run_cli_if_requested as run_audio_decode_worker_if_requested;

#[cfg(not(target_os = "macos"))]
pub fn run_audio_decode_worker_if_requested() -> Option<i32> {
    None
}

mod audio;
mod audio_decode;
mod audio_graph_snapshot;
mod audio_inventory;
mod audio_level;
mod audio_lifecycle;
// Stage 2b-1: the whole-file pins and citations of the property harness's supervisor mirror.
#[cfg(test)]
mod audio_lifecycle_mirror_tests;
// `pub` so the headless benchmark runner (tests/headless_benchmark.rs) can
// call `benchmark::run` directly with a mock AppHandle; not part of any
// stable external API.
#[cfg(test)]
mod barrier_hook;
pub mod benchmark;
mod calendar;
pub mod capture_agent_probe;
mod capture_health;
pub mod capture_helper_probe;
mod cleanup;
mod cli_command;
mod code_signing;
mod commands;
mod core_history;
#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
mod coreml_fetch;
pub mod coreml_installer;
mod correction;
mod delivery_recovery;
pub mod developer_vocabulary_eval;
mod diarization_assignment;
mod diarization_audio;
mod diarization_model;
mod dictation_admission;
mod dictation_context;
#[cfg(test)]
mod dictation_context_equivalence_tests;
mod dictation_diagnostics;
#[cfg(test)]
mod dictation_diagnostics_contract;
mod dictation_executor;
mod dictation_owner;
// Dev-only scripted permission answers for native onboarding tests (#972). Only
// `npm run tauri:dev:fake-permissions` enables the feature, it refuses to build
// without debug assertions, and it is idle unless MURMUR_FAKE_PERMISSIONS is set.
// `fake_permissions_default_tests` pins that a default build has none of it.
#[cfg(all(feature = "fake-permissions", not(debug_assertions)))]
compile_error!("the `fake-permissions` feature is dev-only: it must never be in a release build");
mod dictation_telemetry;
mod dock_watch;
mod edit_watch;
pub mod evaluation;
mod events;
#[cfg(feature = "fake-permissions")]
mod fake_permissions;
#[cfg(all(test, not(feature = "fake-permissions")))]
mod fake_permissions_default_tests;
mod file_output;
mod frontmost;
mod hang_diagnostics;
mod homophone_context;
mod hotkey_release;
mod ide_context;
#[cfg(target_os = "macos")]
mod import_scratch;
// Disk-backed import is macOS only: elsewhere no scratch file can exist.
#[cfg(not(target_os = "macos"))]
mod import_scratch {
    pub(crate) enum ScratchPcm {}
    impl std::ops::Deref for ScratchPcm {
        type Target = [f32];
        fn deref(&self) -> &[f32] {
            match *self {}
        }
    }
    pub(crate) fn transcribe(
        _backend: &mut dyn crate::transcriber::TranscriptionBackend,
        _model_name: &str,
        pcm: &ScratchPcm,
        _kept: Option<&[(usize, usize)]>,
        _language: &str,
        _prompt: Option<&str>,
        _smart_punctuation: bool,
    ) -> Result<String, String> {
        match *pcm {}
    }
}
mod injector;
mod insertion_spacing;
mod kept_recordings;
mod keyboard;
mod last_word;
pub mod launch;
mod learned_edits;
mod legacy_query_cleanup;
mod legacy_transform_cleanup;
mod lid_watch;
mod log_shipper;
mod main_thread_watch;
pub mod managed_child;
mod meeting_artifact;
mod meeting_audio;
mod meeting_bundle;
mod meeting_capture;
pub mod meeting_diarization;
mod meeting_echo;
mod meeting_review;
mod meeting_store;
mod meeting_suggestions;
mod microphone_auto;
mod microphone_preview;
mod microphone_signal;
mod model_artifact;
mod model_digest;
mod model_download;
mod model_hardware_guidance;
mod model_runtime;
mod output_quieting;
mod performance_metrics;
pub mod pipeline_comparison;
mod platform;
mod resource_monitor;
mod sentence_decode;
mod silero_ggml;
mod smart_auto_probe;
mod smart_destination;
mod smart_formatting;
mod smart_turn;
#[cfg(test)]
mod source_test_cases;
mod spoken_numbers;
mod spoken_structure;
mod sqlite_support;
mod state;
mod stop_gesture;
mod stream_reuse;
pub mod telemetry;
// Stage 2b-1: the token normalization of the source pins (shared with the shell ratchet).
#[cfg(test)]
mod token_pin_tests;
pub mod transcriber;
mod transcript_transform;
mod vad;
mod vad_stream;
mod vocab;
mod vocabulary_alias;
mod window_decode;
mod window_state;

#[cfg(all(target_os = "macos", not(test)))]
#[global_allocator]
static ALLOCATOR: alloc::RustZoneAllocator = alloc::RustZoneAllocator;

/// Current Rust heap usage in megabytes (from macOS malloc zone stats).
#[cfg(target_os = "macos")]
pub fn rust_heap_mb() -> u64 {
    alloc::rust_heap_mb()
}

/// Current C/C++ FFI heap usage in megabytes (total zones minus Rust zone).
#[cfg(target_os = "macos")]
pub fn ffi_heap_mb() -> u64 {
    alloc::ffi_heap_mb()
}

#[cfg(target_os = "macos")]
pub fn rust_heap_bytes() -> u64 {
    alloc::rust_heap_bytes()
}

#[cfg(target_os = "macos")]
pub fn ffi_heap_bytes() -> u64 {
    alloc::ffi_heap_bytes()
}

/// Return freed Rust and C/FFI heap pages to the OS after model unloads or
/// large audio buffer drops.
#[cfg(target_os = "macos")]
pub fn release_unused_memory() {
    alloc::release_unused_memory();
}

#[cfg(not(target_os = "macos"))]
pub fn rust_heap_mb() -> u64 {
    0
}

#[cfg(not(target_os = "macos"))]
pub fn ffi_heap_mb() -> u64 {
    0
}

#[cfg(not(target_os = "macos"))]
pub fn rust_heap_bytes() -> u64 {
    0
}

#[cfg(not(target_os = "macos"))]
pub fn ffi_heap_bytes() -> u64 {
    0
}

#[cfg(not(target_os = "macos"))]
pub fn release_unused_memory() {}

use state::AppState;
use std::sync::{Mutex, MutexGuard};
use tauri::menu::{MenuBuilder, MenuItemBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::RunEvent;
use tauri::{Emitter, Manager};

/// Helper trait to recover from poisoned mutexes
pub(crate) trait MutexExt<T> {
    fn lock_or_recover(&self) -> MutexGuard<'_, T>;

    /// Non-blocking sibling of [`MutexExt::lock_or_recover`]: recovers from
    /// poisoning exactly the same way, but returns `None` instead of waiting
    /// when the lock is held. Diagnostics use this so a probe investigating a
    /// stall can never join the queue behind it — contention is reported as a
    /// fact rather than waited out.
    fn try_lock_or_recover(&self) -> Option<MutexGuard<'_, T>>;
}

impl<T> MutexExt<T> for Mutex<T> {
    fn lock_or_recover(&self) -> MutexGuard<'_, T> {
        self.lock().unwrap_or_else(|poisoned| {
            tracing::warn!(target: "system", "Mutex was poisoned, recovering data");
            poisoned.into_inner()
        })
    }

    fn try_lock_or_recover(&self) -> Option<MutexGuard<'_, T>> {
        match self.try_lock() {
            Ok(guard) => Some(guard),
            Err(std::sync::TryLockError::Poisoned(poisoned)) => Some(poisoned.into_inner()),
            Err(std::sync::TryLockError::WouldBlock) => None,
        }
    }
}

pub(crate) struct State {
    pub(crate) app_state: AppState,
    pub(crate) benchmark: std::sync::Arc<benchmark::BenchmarkCoordinator>,
    pub(crate) microphone_startup_benchmark:
        commands::microphone_startup_benchmark::MicrophoneStartupBenchmarkState,
    #[cfg(feature = "internal-benchmark")]
    pub(crate) corpus: commands::corpus::CorpusRecorderState,
    pub(crate) meeting_store: meeting_store::MeetingStore,
    pub(crate) meetings: meeting_capture::MeetingCoordinator,
    pub(crate) meeting_suggestions: meeting_suggestions::MeetingSuggestions,
    pub(crate) delivery_recovery: delivery_recovery::DeliveryRecoveryState,
    pub(crate) capture_health: capture_health::CaptureHealthDiagnostics,
    pub(crate) performance: performance_metrics::PerformanceMetrics,
    pub(crate) dictation_diagnostics: dictation_diagnostics::DictationDiagnostics,
    /// Cached overlay screen geometry
    /// (physical-or-synthetic-notch width, measured menu-bar height) from the
    /// primary NSScreen. Refreshed on the main thread after display changes.
    pub(crate) notch_info: Mutex<Option<commands::overlay::NotchInfo>>,
    /// Complete primary-display snapshot used to coalesce native screen
    /// notifications and skip geometrically identical updates.
    pub(crate) display_snapshot: Mutex<Option<commands::overlay::DisplaySnapshot>>,
    /// Requested logical-point calibration for this session. Native placement
    /// refreshes re-resolve its effective value against the current display, so
    /// a temporary menu-band clamp does not erase the saved/draft intent.
    pub(crate) overlay_calibration: Mutex<commands::overlay::OverlayCalibrationState>,
    /// Last native overlay frame accepted by WindowServer-facing setters. The
    /// click-through dictation preview follows this actual frame.
    pub(crate) overlay_frame: Mutex<Option<commands::overlay::OverlayFrame>>,
    pub(crate) overlay_layout: Mutex<commands::overlay::OverlayLayout>,
}

#[cfg(test)]
impl State {
    /// A default `State` for tests of code that reads shared app state.
    pub(crate) fn for_test() -> Self {
        State {
            app_state: AppState::default(),
            benchmark: std::sync::Arc::new(benchmark::BenchmarkCoordinator::new()),
            microphone_startup_benchmark:
                commands::microphone_startup_benchmark::MicrophoneStartupBenchmarkState::default(),
            #[cfg(feature = "internal-benchmark")]
            corpus: commands::corpus::CorpusRecorderState::default(),
            meeting_store: meeting_store::MeetingStore::default(),
            meetings: meeting_capture::MeetingCoordinator::default(),
            meeting_suggestions: meeting_suggestions::MeetingSuggestions::default(),
            delivery_recovery: delivery_recovery::DeliveryRecoveryState::default(),
            capture_health: capture_health::CaptureHealthDiagnostics::default(),
            performance: performance_metrics::PerformanceMetrics::default(),
            dictation_diagnostics: dictation_diagnostics::DictationDiagnostics::default(),
            notch_info: Mutex::new(None),
            display_snapshot: Mutex::new(None),
            overlay_calibration: Mutex::new(commands::overlay::OverlayCalibrationState::default()),
            overlay_frame: Mutex::new(None),
            overlay_layout: Mutex::new(commands::overlay::OverlayLayout::default()),
        }
    }
}

/// reqwest is built with `rustls-no-provider`, so a process-wide rustls
/// CryptoProvider must exist before any client is built. Idempotent: a second
/// install returns Err, which is ignored.
pub(crate) fn ensure_rustls_provider() {
    let _ = rustls::crypto::ring::default_provider().install_default();
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // First: `exec` replaces the whole process image.
    #[cfg(target_os = "macos")]
    alloc::relaunch_with_space_efficient_malloc();
    if cfg!(target_os = "linux") {
        panic!("Murmur app runs on macOS only");
    }

    ensure_rustls_provider();

    telemetry::install_panic_flush();
    launch::process_start();
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_dialog::init());

    #[cfg(not(feature = "internal-benchmark"))]
    let builder = builder
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .plugin(tauri_plugin_updater::Builder::new().build());

    #[cfg(feature = "internal-benchmark")]
    let builder = builder.plugin(commands::corpus::plugin());

    // Dev fake permissions (#972): a visible marker in the main window.
    #[cfg(feature = "fake-permissions")]
    let builder = builder.on_page_load(|webview, payload| {
        if webview.label() == "main"
            && matches!(payload.event(), tauri::webview::PageLoadEvent::Finished)
            && fake_permissions::is_active()
        {
            let _ = webview.eval(fake_permissions::MARKER_SCRIPT);
        }
    });

    let app = builder
        .manage(State {
            app_state: AppState::default(),
            benchmark: std::sync::Arc::new(benchmark::BenchmarkCoordinator::new()),
            microphone_startup_benchmark:
                commands::microphone_startup_benchmark::MicrophoneStartupBenchmarkState::default(),
            #[cfg(feature = "internal-benchmark")]
            corpus: commands::corpus::CorpusRecorderState::default(),
            meeting_store: meeting_store::MeetingStore::default(),
            meetings: meeting_capture::MeetingCoordinator::default(),
            meeting_suggestions: meeting_suggestions::MeetingSuggestions::default(),
            delivery_recovery: delivery_recovery::DeliveryRecoveryState::default(),
            capture_health: capture_health::CaptureHealthDiagnostics::default(),
            performance: performance_metrics::PerformanceMetrics::default(),
            dictation_diagnostics: dictation_diagnostics::DictationDiagnostics::default(),
            notch_info: Mutex::new(None),
            display_snapshot: Mutex::new(None),
            overlay_calibration: Mutex::new(commands::overlay::OverlayCalibrationState::default()),
            overlay_frame: Mutex::new(None),
            overlay_layout: Mutex::new(commands::overlay::OverlayLayout::default()),
        })
        .invoke_handler(main_thread_watch::instrument_invoke_handler(tauri::generate_handler![
            commands::recording::init_dictation,
            delivery_recovery::retry_last_delivery,
            commands::recording::process_audio,
            commands::recording::get_status,
            commands::recording::configure_dictation,
            commands::recording::report_start_cue_finished,
            commands::recording::start_native_recording,
            commands::recording::stop_native_recording,
            commands::recording::cancel_native_recording,
            commands::recording::cancel_audio_initialization,
            commands::recording::preview_vocabulary_aliases,
            commands::recording::transcribe_file,
            commands::recording::scan_code_vocab,
            commands::recording::cancel_code_vocab_scan,
            commands::recording::get_ide_context_status,
            commands::recording::refresh_ide_context,
            commands::recording::clear_ide_context,
            commands::permissions::open_system_preferences,
            commands::permissions::open_system_audio_preferences,
            commands::permissions::check_accessibility_permission,
            commands::permissions::check_accessibility_restart_needed,
            commands::permissions::restart_murmur_for_permission,
            commands::permissions::set_update_install_in_progress,
            commands::permissions::request_accessibility_permission,
            commands::permissions::reset_accessibility_permission,
            commands::permissions::request_microphone_permission,
            commands::permissions::request_microphone_access,
            commands::permissions::check_microphone_permission,
            commands::permissions::check_microphone_permission_status,
            commands::permissions::reset_microphone_permission,
            commands::permissions::list_audio_devices,
            commands::permissions::get_audio_input_inventory,
            commands::microphone_preview::get_microphone_preview_status,
            commands::microphone_preview::get_smart_auto_microphone_status,
            smart_auto_probe::configure_smart_auto_probe,
            smart_auto_probe::retry_smart_auto_probe,
            commands::microphone_preview::verify_microphone_preview_signal,
            commands::microphone_preview::start_microphone_preview,
            commands::microphone_preview::update_microphone_preview_vad_sensitivity,
            commands::microphone_preview::stop_microphone_preview,
            commands::microphone_preview::cancel_microphone_preview,
            commands::microphone_startup_benchmark::run_microphone_startup_benchmark,
            commands::microphone_startup_benchmark::cancel_microphone_startup_benchmark,
            commands::microphone_startup_benchmark::save_microphone_startup_benchmark_report,
            commands::integrations::is_notchpill_installed,
            dictation_owner::main_page_boot,
            dictation_owner::claim_dictation_owner,
            dictation_owner::dictation_owner_yielded,
            dictation_owner::dictation_owner_listening,
            dictation_owner::overlay_owns_dictation,
            dictation_owner::forward_to_main,
            dictation_owner::wake_main_window,
            dictation_owner::set_main_window_releasable,
            commands::keyboard::start_keyboard_listener,
            commands::keyboard::stop_keyboard_listener,
            commands::keyboard::update_keyboard_key,
            commands::keyboard::begin_key_capture,
            commands::keyboard::cancel_key_capture,
            lid_watch::get_lid_state,
            commands::keyboard::set_fn_capture_input,
            commands::keyboard::set_keyboard_recording,
            commands::keyboard::set_app_disabled,
            commands::keyboard::get_app_disabled,
            commands::keyboard::set_paste_last_shortcut,
            commands::meeting::start_meeting,
            commands::meeting::rename_meeting_remote_speaker,
            diarization_model::get_diarization_model_status,
            diarization_model::remove_diarization_model,
            commands::meeting::stop_meeting,
            commands::meeting::get_meeting_status,
            commands::meeting::get_system_audio_permission_status,
            commands::meeting::request_system_audio_permission,
            commands::meeting::get_meeting_store_status,
            commands::meeting::list_meetings,
            commands::meeting::get_meeting,
            commands::meeting::save_meeting_metadata,
            commands::meeting_calendar::get_calendar_permission_status,
            commands::meeting_calendar::request_calendar_permission,
            commands::meeting_calendar::reset_calendar_permission,
            commands::meeting_calendar::open_calendar_preferences,
            commands::meeting_calendar::get_meeting_calendar_events,
            commands::meeting_calendar::apply_meeting_calendar_event,
            meeting_suggestions::configure_meeting_suggestions,
            meeting_suggestions::get_meeting_suggestion,
            meeting_suggestions::dismiss_meeting_suggestion,
            meeting_audio::get_meeting_audio_manifest,
            meeting_audio::read_meeting_audio_range,
            meeting_audio::get_meeting_audio_capture_busy,
            commands::meeting::save_meeting_review,
            commands::meeting::get_meeting_review_export,
            commands::meeting::save_meeting_review_export,
            commands::meeting_exports::open_meeting_export,
            meeting_bundle::get_meeting_bundle_preview,
            meeting_bundle::save_meeting_bundle_export,
            commands::meeting::delete_meeting,
            commands::meeting::list_meeting_trash,
            commands::meeting::restore_trashed_meeting,
            commands::meeting::delete_trashed_meeting,
            commands::meeting::empty_meeting_trash,
            commands::meeting::delete_all_meetings,
            commands::meeting::prune_meetings,
            commands::export::save_text_export,
            commands::settings_store::load_settings_blob,
            commands::settings_store::save_settings_blob,
            commands::settings_store::patch_overlay_setting,
            commands::settings_store::load_history_blob,
            commands::settings_store::save_history_blob,
            commands::settings_store::load_history_trash_blob,
            commands::settings_store::save_history_trash_blob,
            commands::settings_store::clear_history_trash_blob,
            commands::settings_store::commit_history,
            commands::settings_store::clear_history_blob,
            commands::settings_store::load_stats_blob,
            commands::settings_store::save_stats_blob,
            commands::settings_store::clear_stats_blob,
            commands::settings_store::load_theme_library_blob,
            commands::settings_store::save_theme_library_blob,
            commands::settings_store::clear_theme_library_blob,
            commands::theme::read_theme_file,
            commands::theme::write_theme_file,
            commands::logging::get_log_contents,
            commands::kept_recordings::get_kept_recordings_summary,
            commands::kept_recordings::delete_kept_recordings,
            commands::learned_edits::take_learned_spellings,
            commands::logging::clear_logs,
            commands::logging::log_frontend,
            capture_health::get_capture_health_history,
            commands::performance::list_performance_runs,
            commands::performance::get_performance_run,
            commands::performance::get_performance_resource_window,
            commands::performance::get_performance_store_health,
            commands::performance::recover_performance_store,
            commands::performance::clear_performance_diagnostics,
            commands::performance::show_diagnostics_window,
            commands::performance::get_requested_diagnostics_tab,
            commands::dictation_diagnostics::arm_next_dictation_diagnostic_capture,
            commands::dictation_diagnostics::disarm_next_dictation_diagnostic_capture,
            commands::dictation_diagnostics::get_dictation_diagnostic_capture_status,
            commands::dictation_diagnostics::list_dictation_diagnostic_captures,
            commands::dictation_diagnostics::get_dictation_diagnostic_capture,
            commands::dictation_diagnostics::delete_dictation_diagnostic_capture,
            commands::dictation_diagnostics::upload_dictation_diagnostic_capture,
            commands::models::check_model_exists,
            commands::models::check_specific_model_exists,
            commands::models::get_model_runtime_catalog,
            commands::models::get_model_runtime_status,
            commands::models::get_model_hardware_guidance,
            commands::models::download_model,
            commands::models::cancel_model_download,
            commands::models::remove_model,
            commands::smart_turn::smart_turn_model_status,
            commands::smart_turn::download_smart_turn_model,
            commands::smart_turn::remove_smart_turn_model,
            commands::smart_turn::check_smart_turn,
            commands::streaming_vad::streaming_vad_model_status,
            commands::streaming_vad::download_streaming_vad_model,
            commands::streaming_vad::remove_streaming_vad_model,
            frontmost::list_running_applications,
            commands::benchmark::get_benchmark_models,
            commands::benchmark::get_benchmark_activity,
            commands::benchmark::run_benchmark,
            commands::benchmark::cancel_benchmark,
            commands::benchmark::save_benchmark_report,
            commands::benchmark::open_benchmark_output_folder,
            commands::tray::update_tray_icon,
            commands::tray::set_tray_update_available,
            commands::updater::get_update_install_environment,
            commands::updater::updater_canary,
            commands::overlay::show_overlay,
            commands::overlay::hide_overlay,
            commands::overlay::set_overlay_expanded,
            commands::overlay_material::set_overlay_material,
            commands::overlay_material::set_live_words_material,
            commands::overlay::set_overlay_vertical_offset,
            commands::overlay::show_main_window,
            commands::overlay::get_overlay_geometry,
            commands::overlay::overlay_pointer_sample,
            commands::dictation_preview::show_dictation_preview,
            commands::main_thread_watch::get_main_thread_watch_status,
            commands::main_thread_watch::set_main_thread_watch_armed,
            telemetry::get_event_history,
            telemetry::clear_event_history,
            resource_monitor::get_resource_usage,
            window_state::sync_window_chrome
        ]))
        .on_window_event(|window, event| {
            main_thread_watch::callback(main_thread_watch::window_event_label(event), || {
                window_state::on_event(window, event);
                #[cfg(target_os = "macos")]
                if let tauri::WindowEvent::Destroyed = event {
                    commands::overlay_material::window_destroyed(window.app_handle(), window.label());
                }
                if let tauri::WindowEvent::Focused(true) = event {
                    if window.label() == "main" {
                        commands::native_window::ensure_main_window_resumed(window);
                    }
                }
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    // Main hides instead of closing: its page may still be
                    // working. `dictation_owner` releases it once it is idle.
                    // Diagnostics really closes and is rebuilt on demand.
                    if window.label() == "main" {
                        api.prevent_close();
                        commands::microphone_preview::cancel_for_window_close(
                            window.app_handle().clone(),
                        );
                        commands::native_window::hide_main_window(window);
                        tracing::info!(target: "system", "{} window hidden on close request", window.label());
                    }
                }
            })
        })
        .setup(|app| {
            window_state::initialize(app.handle())?;
            dictation_owner::initialize(app.handle());
            telemetry::init(app.handle().clone());
            #[cfg(feature = "fake-permissions")]
            fake_permissions::announce();
            // After telemetry and Tauri's event loop. Off unless the Diagnostics
            // setting or MURMUR_MAIN_THREAD_WATCH arms it; then it observes every
            // main-thread busy span and labels the app's own main-thread work.
            commands::main_thread_watch::initialize(app.handle());
            launch::milestone("system.launch_process_start");
            let launch_settings = launch::prepare(app.handle());
            audio_inventory::initialize(app.handle().clone());
            smart_auto_probe::initialize(app.handle().clone());
            audio_graph_snapshot::set_app_handle(app.handle().clone());
            // Restore the durable per-device capture backend memo before any
            // capture can start, so a relaunch keeps the fast-fail tier a
            // known-bad machine already earned. Fail-open: an unavailable
            // directory just means this session stays in memory only.
            let settings_dir = commands::settings_store::data_dir(app.handle());
            match &settings_dir {
                Ok(dir) => audio::initialize_capture_memo_persistence(dir.clone()),
                Err(error) => tracing::warn!(
                    target: "audio",
                    "capture backend memo persistence unavailable: {error}"
                ),
            }
            // Restores speakers a previous process left muted mid-dictation,
            // on its own thread. Without a data directory it never mutes.
            output_quieting::initialize(settings_dir.ok());
            log_shipper::start(app.handle());
            #[cfg(target_os = "macos")]
            import_scratch::sweep_in_background();

            if let Some(main_window) = app.get_webview_window("main") {
                commands::native_window::hide_titlebar_separator(&main_window);
                commands::native_window::install_main_window_visibility_observers(&main_window);
            }

            let app_data_root = app.path().app_data_dir()?;
            #[cfg(target_os = "macos")]
            {
                commands::permissions::register_app_handle(app.handle().clone());
                commands::permissions::resume_accessibility_request_after_relaunch(&app_data_root);
            }
            if legacy_query_cleanup::cleanup(&app_data_root).is_err() {
                tracing::warn!(target: "system", "legacy conversation cleanup failed");
            }
            if legacy_transform_cleanup::cleanup(&app_data_root).is_err() {
                tracing::warn!(target: "system", "legacy transform capture cleanup failed");
            }
            let kept_recordings_root = kept_recordings::root(&app_data_root);
            tauri::async_runtime::spawn_blocking(move || {
                kept_recordings::expire(&kept_recordings_root, kept_recordings::now_ms())
            });
            let performance_root = app_data_root.join("diagnostics");
            if let Err(error) = app
                .state::<State>()
                .capture_health
                .initialize(performance_root.clone(), &telemetry::event_jsonl_paths())
            {
                tracing::warn!(
                    target: "system",
                    diagnostics_available = false,
                    "capture-health diagnostics store unavailable: {}",
                    error
                );
            }
            if let Err(error) = app
                .state::<State>()
                .performance
                .initialize(performance_root.clone(), Some(app.handle().clone()))
            {
                tracing::warn!(
                    target: "system",
                    diagnostics_available = false,
                    "performance diagnostics store unavailable: {}",
                    error
                );
            }
            if app
                .state::<State>()
                .dictation_diagnostics
                .initialize(performance_root.join("dictation-captures"))
                .is_err()
            {
                tracing::warn!(
                    target: "system",
                    diagnostics_available = false,
                    "dictation diagnostic capture store unavailable"
                );
            }

            let meeting_root = app.path().app_data_dir()?.join("meetings");
            diarization_audio::sweep_abandoned(&meeting_root);
            let meeting_status = app
                .state::<State>()
                .meeting_store
                .initialize(meeting_root, launch_settings.skip_unchanged_meeting_backup);
            tracing::info!(
                target: "meeting",
                availability = ?meeting_status.availability,
                schema_version = meeting_status.schema_version,
                session_count = meeting_status.session_count,
                pending_segment_count = meeting_status.pending_segment_count,
                "meeting transcript store initialized"
            );
            if let Ok(repository) = app.state::<State>().meeting_store.repository() {
                app.state::<State>()
                    .meetings
                    .recover_pending(app.handle().clone(), repository);
            }

            tracing::info!(target: "system", "app setup — Murmur v{}", env!("CARGO_PKG_VERSION"));

            // Emit startup baseline memory snapshot
            {
                let rss = resource_monitor::get_process_rss_mb();
                let heap = rust_heap_mb();
                let ffi = ffi_heap_mb();
                tracing::info!(target: "system", event_code = "system.startup_baseline", rss_mb = rss, rust_heap_mb = heap, ffi_heap_mb = ffi, "startup_baseline");
            }

            // Periodic heartbeat: memory telemetry + idle timeout
            resource_monitor::start_heartbeat(app.handle().clone());

            // Cache notch dimensions on the main thread (safe for NSScreen APIs).
            // The placement worker re-checks them right after the observers
            // below are registered, while the menu bar settles.
            let display_snapshot = commands::overlay::capture_display_snapshot(app.handle());
            let notch = display_snapshot.notch_info;
            {
                let state = app.state::<State>();
                *state.notch_info.lock_or_recover() = notch;
                *state.display_snapshot.lock_or_recover() = Some(display_snapshot);
            }

            // Re-enable mouse events on the overlay window. focusable:false
            // sets ignoresMouseEvents=true; override that while keeping the
            // macOS window non-activating.
            #[cfg(target_os = "macos")]
            if let Some(overlay_win) = app.get_webview_window("overlay") {
                tracing::info!(target: "system", "setup: overlay window found, enabling cursor events");
                commands::native_window::draw_overlay_on_cpu(&overlay_win);
                commands::overlay::position_overlay_default(&overlay_win, notch, "startup");
                let _ = main_thread_watch::section("overlay.show", || overlay_win.show());
                if let Err(e) = main_thread_watch::queued_section(
                    "overlay.set_ignore_cursor_events",
                    "applied.overlay.set_ignore_cursor_events",
                    || overlay_win.set_ignore_cursor_events(false),
                ) {
                    tracing::warn!(target: "system", "Failed to set overlay cursor events: {}", e);
                }
            } else {
                tracing::warn!(target: "system", "setup: overlay window NOT found");
            }

            // Start the overlay placement worker and listen for display config
            // changes (monitor plug/unplug, lid open/close) to re-detect notch
            // info and reposition the overlay.
            commands::overlay::register_screen_change_observer(app.handle().clone());
            #[cfg(target_os = "macos")]
            commands::overlay_material::register_observers(app.handle().clone());
            audio_lifecycle::register_sleep_wake_observer();
            frontmost::register_delivery_transition_observers();
            commands::overlay::request_placement_refresh(
                commands::overlay::PlacementTrigger::Startup,
            );
            smart_destination::start(app.handle().clone());
            meeting_suggestions::initialize(app.handle().clone());
            #[cfg(not(feature = "internal-benchmark"))]
            commands::tray::register_update_wake_observer(app.handle().clone());

            // Overwrite the transform-review window's initial size from Rust's
            // COMPACT_W/COMPACT_H so tauri.conf.json's matching literal is only
            // ever a startup-flash guard, never the source of truth.

            // Restore tray icon (removed by PR #63 overlay work).
            let idle_icon_data = if keyboard::is_app_disabled() {
                commands::tray::make_disabled_tray_icon_data()
            } else {
                commands::tray::make_tray_icon_data()
            };
            let show_item = MenuItemBuilder::with_id("show", "Show Murmur").build(app)?;
            let paste_last_item =
                MenuItemBuilder::with_id("paste_last", "Paste Last / Retry Delivery").build(app)?;
            let disabled_item = tauri::menu::CheckMenuItemBuilder::with_id("toggle_disabled", "Disable Murmur")
                .checked(keyboard::is_app_disabled())
                .build(app)?;
            let quit_item = MenuItemBuilder::with_id("quit", "Quit Murmur").build(app)?;
            let tray_menu = MenuBuilder::new(app).item(&show_item);
            #[cfg(not(feature = "internal-benchmark"))]
            let (tray_menu, update_item) = {
                let update_item =
                    MenuItemBuilder::with_id("check_updates", "Check for Updates…").build(app)?;
                (tray_menu.item(&update_item), update_item)
            };
            let tray_menu = tray_menu
                .item(&paste_last_item)
                .separator()
                .item(&disabled_item)
                .separator()
                .item(&quit_item)
                .build()?;
            commands::keyboard::register_tray_disabled_item(disabled_item.clone());
            #[cfg(not(feature = "internal-benchmark"))]
            commands::tray::register_tray_update_item(update_item);
            let handle = app.handle().clone();
            TrayIconBuilder::with_id("main-tray")
                .icon(tauri::image::Image::new(&idle_icon_data, 66, 66))
                .icon_as_template(true)
                .tooltip("Murmur")
                .menu(&tray_menu)
                .show_menu_on_left_click(false)
                .on_menu_event(move |app_handle, event| {
                    main_thread_watch::callback("tray.menu_event", || match event.id().as_ref() {
                        "show" => {
                            commands::native_window::open_main_window(app_handle);
                        }
                        "toggle_disabled" => {
                            let new_disabled = !keyboard::is_app_disabled();
                            if let Err(e) = commands::keyboard::set_app_disabled(app_handle.clone(), new_disabled) {
                                tracing::warn!(target: "keyboard", "tray disable toggle failed: {}", e);
                            }
                        }
                        "paste_last" => {
                            delivery_recovery::spawn_retry(app_handle.clone());
                        }
                        "check_updates" => {
                            commands::native_window::open_main_window(app_handle);
                            let _ = app_handle.emit("check-for-updates-requested", ());
                        }
                        "quit" => {
                            app_handle.exit(0);
                        }
                        _ => {}
                    });
                })
                .on_tray_icon_event(move |_tray, event| {
                    main_thread_watch::callback("tray.icon_event", || if matches!(event, TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    }) {
                        commands::native_window::open_main_window(&handle);
                    });
                })
                .build(app)?;

            launch::milestone("system.launch_native_setup_done");

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|_app_handle, _event| {
        main_thread_watch::callback(main_thread_watch::run_event_label(&_event), || {
            // Suppress Tauri's default RunEvent::Reopen behaviour which shows
            // the main window whenever the macOS app is activated — including
            // when the overlay is clicked.  We only re-show the main window
            // when there are truly no visible windows (e.g. dock-icon click
            // after the user closed everything).
            #[cfg(target_os = "macos")]
            if let RunEvent::Reopen {
                has_visible_windows,
                ..
            } = &_event
            {
                if !has_visible_windows {
                    commands::native_window::open_main_window(_app_handle);
                }
            }

            if let RunEvent::Exit = &_event {
                output_quieting::shutdown();
                audio_lifecycle::retire_standby();
                window_state::flush(_app_handle);
                smart_destination::set_enabled(false);
                audio_inventory::shutdown();
                #[cfg(target_os = "macos")]
                import_scratch::remove_named();
                // App-exit teardown: stop resident native helpers so none outlive
                // the app (all no-op when no child is running).
                #[cfg(target_os = "macos")]
                if let Some(state) = _app_handle.try_state::<State>() {
                    let _ = meeting_diarization::cancel_all();
                    state.meetings.shutdown(_app_handle);
                    state.meeting_suggestions.shutdown();
                    // After the active meeting has saved its last segment.
                    state.meeting_store.checkpoint_on_exit();
                }
                // Last: write out the log tail.
                telemetry::flush_on_exit();
            }
        })
    });
}
