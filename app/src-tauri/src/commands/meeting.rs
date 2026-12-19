use crate::meeting_capture::{
    MeetingCaptureConfig, MeetingRuntimeStatus, SystemAudioAccess, SystemAudioPermissionState,
};
use crate::meeting_review::{
    MeetingReviewExportFormat, MeetingWorkspace, SaveMeetingReviewRequest,
};
use crate::meeting_store::{
    MeetingPage, MeetingRepository, MeetingSession, MeetingStoreStatus, SaveMeetingMetadataRequest,
};
use crate::microphone_auto::SmartAutoRequest;
use crate::state::AppState;
// The tests below name the status; production reads it through `admit`.
#[cfg(test)]
use crate::state::DictationStatus;
use crate::{MutexExt, State};
use serde::Deserialize;
use std::sync::atomic::Ordering;
use tauri::Emitter;
use uuid::Uuid;

fn require_main_window(label: &str) -> Result<(), String> {
    if label == "main" {
        Ok(())
    } else {
        Err("Meeting metadata can only be changed in the main window.".into())
    }
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StartMeetingRequest {
    #[serde(default)]
    pub device_name: Option<String>,
    #[serde(default)]
    pub smart_auto: Option<SmartAutoRequest>,
    #[serde(default)]
    pub retain_audio: bool,
    #[serde(default)]
    pub retention_days: Option<u32>,
    #[serde(default = "default_max_sessions")]
    pub max_sessions: u32,
    #[serde(default)]
    pub echo_cancellation: bool,
    #[serde(default)]
    pub diarization: bool,
    #[serde(default)]
    pub suggestion_token: Option<String>,
}

fn default_max_sessions() -> u32 {
    100
}

/// Retention window bounds shared by `start_meeting` and `prune_meetings`:
/// at least a day, at most roughly ten years.
const MIN_RETENTION_DAYS: u32 = 1;
const MAX_RETENTION_DAYS: u32 = 3650;

/// Session-count bounds shared by `start_meeting` and `prune_meetings`: keep
/// at least one session, cap unreasonably large requests.
const MIN_KEPT_SESSIONS: u32 = 1;
const MAX_KEPT_SESSIONS: u32 = 10_000;

/// Clamp a caller-supplied retention window to `[MIN_RETENTION_DAYS,
/// MAX_RETENTION_DAYS]`. `None` (no retention limit) passes through
/// unchanged.
fn clamp_retention_days(retention_days: Option<u32>) -> Option<u32> {
    retention_days.map(|days| days.clamp(MIN_RETENTION_DAYS, MAX_RETENTION_DAYS))
}

/// Clamp a caller-supplied session cap to `[MIN_KEPT_SESSIONS,
/// MAX_KEPT_SESSIONS]`. Zero is not a cap anyone chose (the settings field
/// never commits it), so it falls back to the default instead of the most
/// destructive cap, which would prune every meeting but the newest.
fn clamp_max_sessions(max_sessions: u32) -> u32 {
    if max_sessions == 0 {
        return default_max_sessions();
    }
    max_sessions.clamp(MIN_KEPT_SESSIONS, MAX_KEPT_SESSIONS)
}

/// The literal `admit(MeetingPostClaim)` refuses with; tests pin it.
#[cfg(test)]
const MEETING_RESTARTING: &str =
    "Murmur is restarting to finish a permission reset. Try again in a moment.";

/// Mark a meeting (or the System Audio permission request) as owning capture.
///
/// The flag is raised first and the relaunch commitment read after it. The
/// relaunch commits first and reads the activity flag after. Whichever happens
/// second sees the other, so a meeting is either seen by the relaunch (which
/// then does not exit) or refused here. On refusal nothing stays claimed.
fn claim_meeting_ownership(app_state: &AppState, inference: bool) -> Result<(), &'static str> {
    app_state.meeting_active.store(true, Ordering::SeqCst);
    if inference {
        app_state
            .meeting_inference_active
            .store(true, Ordering::SeqCst);
    }
    // Test builds only: the point between the stores and the re-read, where a
    // relaunch can commit (the `bb66238b` race).
    #[cfg(test)]
    crate::barrier_hook::at("meeting.claim.stored");
    // `MeetingPostClaim`: the re-read of `relaunch_committed` after the stores.
    if let Err(refusal) = crate::dictation_admission::meeting_post_claim(
        crate::commands::permissions::relaunch_committed(),
    ) {
        app_state.meeting_active.store(false, Ordering::SeqCst);
        if inference {
            app_state
                .meeting_inference_active
                .store(false, Ordering::SeqCst);
        }
        return Err(refusal);
    }
    Ok(())
}

/// `MeetingPreClaim`: relaunch, mic-startup check, corpus, `meeting_active`,
/// `meeting_inference_active`, `audio_active`, file, benchmark, then the
/// dictation status, evaluated by `admit` in that read order.
pub(crate) fn meeting_conflict(state: &State) -> Option<&'static str> {
    crate::dictation_admission::meeting_pre_claim(state)
}

#[tauri::command]
pub async fn start_meeting(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    request: StartMeetingRequest,
    state: tauri::State<'_, State>,
) -> Result<MeetingSession, String> {
    crate::audio_lifecycle::retire_standby();
    let _transition = if request.suggestion_token.is_some() {
        require_main_window(window.label())?;
        state.app_state.recording_transition.lock().await
    } else {
        crate::commands::microphone_preview::transition_after_stopping_preview(&app, state.inner())
            .await?
    };
    let suggestion = if let Some(token) = request.suggestion_token.as_deref() {
        if crate::calendar::permission_status()
            != crate::calendar::CalendarPermissionStatus::Granted
        {
            return Err(crate::calendar::ACCESS_REQUIRED.into());
        }
        let frontmost = crate::meeting_suggestions::frontmost_bundle_id(&app).await;
        let selected = state.meeting_suggestions.accept(
            token,
            frontmost.as_deref(),
            crate::meeting_suggestions::is_busy(&state),
        )?;
        crate::meeting_suggestions::publish(&app);
        Some(selected)
    } else {
        None
    };
    crate::meeting_diarization::cancel_all()?;
    if let Some(error) = meeting_conflict(&state) {
        return Err(error.to_string());
    }
    if crate::keyboard::is_app_disabled() {
        return Err("Enable Murmur before starting a meeting.".to_string());
    }

    let (repository, session, config) = prepare_meeting_session(
        &request,
        &state.app_state,
        suggestion.as_ref(),
        || state.meeting_store.repository(),
        |id| invalidate_trashed_meeting(&app, id),
    )?;
    if let Err(error) = state.meetings.start(app, repository.clone(), config) {
        state
            .app_state
            .meeting_active
            .store(false, Ordering::SeqCst);
        state
            .app_state
            .meeting_inference_active
            .store(false, Ordering::SeqCst);
        let _ = repository.finish_session(
            &session.id,
            crate::meeting_store::MeetingSessionStatus::Failed,
            Some("supervisor_unavailable"),
        );
        return Err(error);
    }
    Ok(session)
}

fn prepare_meeting_session(
    request: &StartMeetingRequest,
    app_state: &AppState,
    suggestion: Option<&crate::calendar::SuggestionEvent>,
    repository: impl FnOnce() -> Result<MeetingRepository, String>,
    invalidate_audio: impl FnMut(&str),
) -> Result<(MeetingRepository, MeetingSession, MeetingCaptureConfig), String> {
    // Refusal must precede retention pruning, session creation, and ownership.
    let device_id = crate::microphone_auto::resolve_capture_device(
        request.device_name.clone(),
        request.smart_auto.as_ref(),
    )?;
    let (model_name, language, vad_sensitivity, smart_punctuation) = {
        let dictation = app_state.dictation.lock_or_recover();
        (
            dictation.model_name.clone(),
            dictation.language.clone(),
            dictation.vad_sensitivity,
            dictation.smart_punctuation,
        )
    };
    if !crate::model_runtime::model_installed(&model_name) {
        return Err(
            "Install the selected transcription model before starting a meeting.".to_string(),
        );
    }
    if crate::vad::is_enabled(vad_sensitivity) && !crate::vad::vad_model_exists() {
        return Err(
            "Install the Voice Activity Detection model before starting a meeting.".to_string(),
        );
    }

    let repository = repository()?;
    let _ = repository.prune(
        clamp_retention_days(request.retention_days),
        // Leave space for the session this start is about to insert.
        clamp_max_sessions(request.max_sessions).saturating_sub(1),
        invalidate_audio,
    );
    let generation = app_state.next_meeting_generation();
    let session_id = Uuid::new_v4().to_string();
    let mut session = repository.create_session(
        &session_id,
        &model_name,
        &language,
        smart_punctuation,
        request.retain_audio,
    )?;
    if let Some(suggestion) = suggestion {
        match repository.save_calendar_metadata(SaveMeetingMetadataRequest {
            session_id: session_id.clone(),
            title: Some(suggestion.title.clone()),
            attendees: suggestion.attendees.clone(),
        }) {
            Ok(workspace) => session = workspace.session,
            Err(error) => {
                let _ = repository.finish_session(
                    &session_id,
                    crate::meeting_store::MeetingSessionStatus::Failed,
                    Some("supervisor_unavailable"),
                );
                return Err(error);
            }
        }
    }
    crate::audio::prepare::capture_claimed(crate::audio::prepare::CaptureClaim::Meeting);
    if let Err(error) = claim_meeting_ownership(app_state, true) {
        // A permission relaunch committed to exiting between the admission check
        // and here. Leave no half-started session behind.
        let _ = repository.finish_session(
            &session_id,
            crate::meeting_store::MeetingSessionStatus::Failed,
            Some("supervisor_unavailable"),
        );
        return Err(error.to_string());
    }
    let config = MeetingCaptureConfig {
        generation,
        session_id: session_id.clone(),
        vad_sensitivity,
        diarization: request.diarization && crate::diarization_model::installed(),
        device_id: device_id.filter(|device| device != "system_default"),
        echo_cancellation: if request.echo_cancellation {
            murmur_capture_helper_protocol::EchoCancellationMode::Enabled
        } else {
            murmur_capture_helper_protocol::EchoCancellationMode::Disabled
        },
    };
    Ok((repository, session, config))
}

#[cfg(test)]
mod admission_tests {
    use super::*;

    #[test]
    fn a_committed_relaunch_refuses_a_meeting_at_admission_and_at_ownership() {
        let state = State::for_test();
        assert_eq!(meeting_conflict(&state), None);
        let _committed = crate::commands::permissions::CommittedRelaunchForTest::raise();
        assert_eq!(meeting_conflict(&state), Some(MEETING_RESTARTING));

        // Past admission, claiming ownership while committed backs out cleanly.
        for inference in [true, false] {
            let app_state = AppState::default();
            assert_eq!(
                claim_meeting_ownership(&app_state, inference),
                Err(MEETING_RESTARTING)
            );
            assert!(!app_state.meeting_active.load(Ordering::SeqCst));
            assert!(!app_state.meeting_inference_active.load(Ordering::SeqCst));
        }
    }

    /// `bb66238b` (appendix C13.3, Stage 4): a permission relaunch commits *after*
    /// a meeting claim stored its flags and *before* the claim reads the commitment.
    /// A test barrier (`meeting.claim.stored`, between the stores and the re-read)
    /// stands in that window and raises the commitment there; the post-claim re-read
    /// (`MeetingPostClaim`) refuses with `MEETING_RESTARTING` and the claim is undone
    /// (`meeting_active` back to false). The barrier hook also asserts the flags are
    /// already stored when it runs, so a claim that reads the commitment before its
    /// stores never sees it. The dictation half is
    /// `recording::bug_replay_tests::bug_relaunch_vs_dictation_start`.
    ///
    /// Revert: remove the post-claim re-read from `claim_meeting_ownership`.
    /// Mutations: move the `relaunch_committed` read before the stores (the race is
    /// then missed); remove the `relaunch_recheck` refusal from `MeetingPostClaim`.
    #[test]
    fn bug_relaunch_vs_meeting_claim() {
        // No relaunch: the claim holds.
        let app_state = AppState::default();
        assert_eq!(claim_meeting_ownership(&app_state, true), Ok(()));
        assert!(app_state.meeting_active.load(Ordering::SeqCst));
        for inference in [true, false] {
            let app_state = std::sync::Arc::new(AppState::default());
            let seen = std::sync::Arc::clone(&app_state);
            let committed = std::rc::Rc::new(std::cell::RefCell::new(None));
            let hook_committed = std::rc::Rc::clone(&committed);
            let reached = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
            let hook_reached = std::sync::Arc::clone(&reached);
            let _hook = crate::barrier_hook::install(move |point| {
                if point != "meeting.claim.stored" {
                    return;
                }
                assert!(
                    seen.meeting_active.load(Ordering::SeqCst),
                    "the barrier is after the ownership stores"
                );
                hook_reached.store(true, Ordering::SeqCst);
                *hook_committed.borrow_mut() =
                    Some(crate::commands::permissions::CommittedRelaunchForTest::raise());
            });
            assert_eq!(
                claim_meeting_ownership(&app_state, inference),
                Err(MEETING_RESTARTING)
            );
            assert!(reached.load(Ordering::SeqCst), "the barrier was reached");
            assert!(
                committed.borrow().is_some(),
                "the commitment was raised at the barrier"
            );
            assert!(!app_state.meeting_active.load(Ordering::SeqCst));
            assert!(!app_state.meeting_inference_active.load(Ordering::SeqCst));
        }
    }

    #[test]
    fn claiming_meeting_ownership_sets_the_flags_when_no_relaunch_is_committed() {
        let app_state = AppState::default();
        assert_eq!(claim_meeting_ownership(&app_state, true), Ok(()));
        assert!(app_state.meeting_active.load(Ordering::SeqCst));
        assert!(app_state.meeting_inference_active.load(Ordering::SeqCst));
        let permission_only = AppState::default();
        assert_eq!(claim_meeting_ownership(&permission_only, false), Ok(()));
        assert!(permission_only.meeting_active.load(Ordering::SeqCst));
        assert!(!permission_only
            .meeting_inference_active
            .load(Ordering::SeqCst));
    }

    #[test]
    fn refused_auto_input_leaves_meeting_store_and_ownership_untouched() {
        let app_state = AppState::default();
        for device_name in [None, Some("manual-input".to_string())] {
            let request = StartMeetingRequest {
                device_name,
                smart_auto: Some(SmartAutoRequest {
                    approved_device_ids: vec!["never-verified-test-input".to_string()],
                    preferred_device_ids: vec![],
                    allow_continuity: false,
                    require_recent_signal: true,
                }),
                retain_audio: false,
                retention_days: Some(1),
                max_sessions: 1,
                echo_cancellation: false,
                diarization: false,
                suggestion_token: None,
            };
            let result = prepare_meeting_session(
                &request,
                &app_state,
                None,
                || panic!("a refused input must not access or prune the meeting store"),
                |_| panic!("a refused input must not invalidate playback"),
            );
            assert!(result.is_err_and(|error| error.contains("Smart Auto")));
            assert!(!app_state.meeting_active.load(Ordering::SeqCst));
            assert!(!app_state.meeting_inference_active.load(Ordering::SeqCst));
            assert_eq!(app_state.meeting_generation.load(Ordering::SeqCst), 0);
            assert_eq!(
                app_state.dictation.lock_or_recover().status,
                DictationStatus::Idle
            );
        }
    }
}

#[tauri::command]
pub async fn stop_meeting(
    app: tauri::AppHandle,
    state: tauri::State<'_, State>,
) -> Result<(), String> {
    let _transition = state.app_state.recording_transition.lock().await;
    state.meetings.stop(&app)
}

#[tauri::command]
pub fn get_meeting_status(state: tauri::State<'_, State>) -> MeetingRuntimeStatus {
    state.meetings.status()
}

#[tauri::command]
pub fn get_system_audio_permission_status(
    state: tauri::State<'_, State>,
) -> SystemAudioPermissionState {
    #[cfg(feature = "fake-permissions")]
    if let Some(fake) =
        crate::fake_permissions::state(crate::fake_permissions::Permission::SystemAudio)
    {
        return crate::fake_permissions::system_audio_state(fake);
    }
    state.meetings.permission_status()
}

#[tauri::command]
pub async fn request_system_audio_permission(
    app: tauri::AppHandle,
    state: tauri::State<'_, State>,
) -> Result<SystemAudioAccess, String> {
    // Dev fake permissions (#972): answer from the script without starting a
    // real tap, so no capture, ownership claim, or audio device is touched.
    #[cfg(feature = "fake-permissions")]
    if let Some(fake) =
        crate::fake_permissions::request_and_wait(crate::fake_permissions::Permission::SystemAudio)
            .await
    {
        let access = crate::fake_permissions::system_audio_access(fake);
        let _ = app.emit("system-audio-permission-changed", &access);
        return Ok(access);
    }
    {
        let _transition = crate::commands::microphone_preview::transition_after_stopping_preview(
            &app,
            state.inner(),
        )
        .await?;
        if let Some(error) = meeting_conflict(&state) {
            return Err(error.to_string());
        }
        claim_meeting_ownership(&state.app_state, false)?;
    }
    let coordinator = state.meetings.clone();
    let joined = tauri::async_runtime::spawn_blocking(move || coordinator.request_permission())
        .await
        .map_err(|_| "The System Audio permission request stopped unexpectedly.".to_string());
    state
        .app_state
        .meeting_active
        .store(false, Ordering::SeqCst);
    crate::smart_auto_probe::wake();
    let result = joined?;
    if let Ok(access) = result.as_ref() {
        let _ = app.emit("system-audio-permission-changed", access);
    }
    result
}

#[tauri::command]
pub fn get_meeting_store_status(state: tauri::State<'_, State>) -> MeetingStoreStatus {
    state.meeting_store.status()
}

#[tauri::command]
pub fn list_meetings(
    query: Option<String>,
    offset: Option<u64>,
    limit: Option<u32>,
    state: tauri::State<'_, State>,
) -> Result<MeetingPage, String> {
    state.meeting_store.repository()?.list_sessions(
        query.as_deref(),
        offset.unwrap_or(0),
        limit.unwrap_or(25),
    )
}

#[tauri::command]
pub fn get_meeting(id: String, state: tauri::State<'_, State>) -> Result<MeetingWorkspace, String> {
    state.meeting_store.repository()?.workspace(id.trim())
}

#[tauri::command]
pub fn save_meeting_metadata(
    window: tauri::WebviewWindow,
    request: SaveMeetingMetadataRequest,
    state: tauri::State<'_, State>,
) -> Result<MeetingWorkspace, String> {
    require_main_window(window.label())?;
    state.meeting_store.repository()?.save_metadata(request)
}

#[tauri::command]
pub fn save_meeting_review(
    request: SaveMeetingReviewRequest,
    state: tauri::State<'_, State>,
) -> Result<MeetingWorkspace, String> {
    let id = request.session_id.trim();
    if state.meetings.status().session_id.as_deref() == Some(id) && state.meetings.is_active() {
        return Err("Stop this meeting before editing its review.".into());
    }
    state.meeting_store.repository()?.save_review(request)
}

#[tauri::command]
pub fn get_meeting_review_export(
    id: String,
    format: MeetingReviewExportFormat,
    state: tauri::State<'_, State>,
) -> Result<String, String> {
    let workspace = state.meeting_store.repository()?.workspace(id.trim())?;
    crate::meeting_review::render_export(&workspace, format)
}

#[tauri::command]
pub async fn save_meeting_review_export(
    window: tauri::WebviewWindow,
    id: String,
    format: MeetingReviewExportFormat,
    path: String,
    state: tauri::State<'_, State>,
) -> Result<u64, String> {
    require_main_window(window.label())?;
    let repository = state.meeting_store.repository()?;
    tauri::async_runtime::spawn_blocking(move || {
        let expected = format.extension();
        if std::path::Path::new(&path)
            .extension()
            .and_then(|extension| extension.to_str())
            .is_none_or(|extension| !extension.eq_ignore_ascii_case(expected))
        {
            return Err(format!("Choose a .{expected} file for this export format."));
        }
        let workspace = repository.workspace(id.trim())?;
        let contents = crate::meeting_review::render_export(&workspace, format)?;
        let path = std::path::Path::new(&path);
        super::export::validate_export_path(path)?;
        if contents.len() > super::export::MAX_EXPORT_BYTES {
            return Err("This meeting export exceeds the size limit.".into());
        }
        super::meeting_exports::publish(
            path,
            |file| {
                use std::io::Write;
                file.write_all(contents.as_bytes())
                    .map_err(|_| "Could not write the meeting export.")?;
                Ok(contents.len() as u64)
            },
            || Ok(()),
        )
    })
    .await
    .map_err(|_| "Could not save the meeting export.".to_string())?
}

#[tauri::command]
pub fn delete_meeting(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    id: String,
    state: tauri::State<'_, State>,
) -> Result<(), String> {
    require_main_window(window.label())?;
    let id = id.trim();
    if state.meetings.status().session_id.as_deref() == Some(id) && state.meetings.is_active() {
        return Err("Stop this meeting before deleting it.".to_string());
    }
    crate::meeting_diarization::cancel_session(id)?;
    state
        .meeting_store
        .repository()?
        .trash_session(id, meeting_clock())?;
    crate::meeting_audio::invalidate_playback(&app, Some(id));
    Ok(())
}

fn meeting_clock() -> u64 {
    crate::sqlite_support::now_ms().try_into().unwrap_or(0)
}

fn invalidate_trashed_meeting(app: &tauri::AppHandle, id: &str) {
    let _ = crate::meeting_diarization::cancel_session(id);
    crate::meeting_audio::invalidate_playback(app, Some(id));
}

#[tauri::command]
pub async fn list_meeting_trash(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, State>,
    purge_expired: bool,
) -> Result<Vec<crate::meeting_store::TrashedMeeting>, String> {
    require_main_window(window.label())?;
    let repository = state.meeting_store.repository()?;
    run_trash_io(move || {
        let now = meeting_clock();
        if purge_expired {
            repository.purge_trash(Some(now))?;
        }
        repository.list_trash(now)
    })
    .await
}

#[tauri::command]
pub fn restore_trashed_meeting(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, State>,
    id: String,
) -> Result<(), String> {
    require_main_window(window.label())?;
    state
        .meeting_store
        .repository()?
        .restore_session(&id, meeting_clock())
}

#[tauri::command]
pub async fn delete_trashed_meeting(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, State>,
    id: String,
) -> Result<(), String> {
    require_main_window(window.label())?;
    let repository = state.meeting_store.repository()?;
    run_trash_io(move || repository.delete_trashed_session(&id)).await
}

#[tauri::command]
pub async fn empty_meeting_trash(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, State>,
) -> Result<(), String> {
    require_main_window(window.label())?;
    let repository = state.meeting_store.repository()?;
    run_trash_io(move || repository.purge_trash(None)).await
}

async fn run_trash_io<T: Send + 'static>(
    action: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(action)
        .await
        .map_err(|_| "Murmur could not access meeting Trash.".to_string())?
}

#[tauri::command]
pub fn delete_all_meetings(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, State>,
) -> Result<(), String> {
    require_main_window(window.label())?;
    if state.meetings.is_active() {
        return Err("Stop the active meeting before deleting meeting history.".to_string());
    }

    crate::meeting_diarization::cancel_all()?;
    crate::meeting_audio::invalidate_playback(&app, None);
    state.meeting_store.repository()?.delete_all()
}

#[tauri::command]
pub fn prune_meetings(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    retention_days: Option<u32>,
    max_sessions: u32,
    state: tauri::State<'_, State>,
) -> Result<u64, String> {
    require_main_window(window.label())?;
    state.meeting_store.repository()?.prune(
        clamp_retention_days(retention_days),
        clamp_max_sessions(max_sessions),
        |id| invalidate_trashed_meeting(&app, id),
    )
}

#[tauri::command]
pub fn rename_meeting_remote_speaker(
    state: tauri::State<'_, State>,
    session_id: String,
    speaker_id: u32,
    label: String,
) -> Result<MeetingWorkspace, String> {
    state
        .meeting_store
        .repository()?
        .rename_remote_speaker(&session_id, speaker_id, &label)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn meeting_metadata_changes_require_the_main_window() {
        assert!(require_main_window("main").is_ok());
        for label in ["overlay", "diagnostics", "transform-review"] {
            assert!(require_main_window(label).is_err());
        }
    }

    #[test]
    fn clamp_retention_days_table() {
        let cases: &[(Option<u32>, Option<u32>)] = &[
            (None, None),
            (Some(0), Some(MIN_RETENTION_DAYS)),
            (Some(1), Some(1)),
            (Some(3650), Some(3650)),
            (Some(3651), Some(MAX_RETENTION_DAYS)),
            (Some(u32::MAX), Some(MAX_RETENTION_DAYS)),
        ];
        for (input, expected) in cases {
            assert_eq!(
                clamp_retention_days(*input),
                *expected,
                "clamp_retention_days({input:?})"
            );
        }
    }

    #[test]
    fn clamp_max_sessions_table() {
        let cases: &[(u32, u32)] = &[
            (0, default_max_sessions()),
            (1, MIN_KEPT_SESSIONS),
            (100, 100),
            (10_000, 10_000),
            (10_001, MAX_KEPT_SESSIONS),
            (u32::MAX, MAX_KEPT_SESSIONS),
        ];
        for (input, expected) in cases {
            assert_eq!(
                clamp_max_sessions(*input),
                *expected,
                "clamp_max_sessions({input})"
            );
        }
    }
}
