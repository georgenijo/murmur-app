//! EventKit is unavailable on the Linux test host.

use std::sync::Arc;

use super::{
    AtomicBool, CalendarEventCandidate, CalendarPermissionStatus, CalendarWindow, SuggestionEvent,
    UNAVAILABLE,
};

pub(crate) fn permission_status() -> CalendarPermissionStatus {
    CalendarPermissionStatus::Unsupported
}

pub(crate) async fn request_permission(
    _app: &tauri::AppHandle,
) -> Result<CalendarPermissionStatus, String> {
    Ok(permission_status())
}

pub(crate) async fn query_events(
    _session_id: String,
    _window: CalendarWindow,
) -> Result<Vec<CalendarEventCandidate>, String> {
    Err(UNAVAILABLE.into())
}

pub(crate) async fn query_suggestion_events(
    _window: CalendarWindow,
    _permit: Arc<AtomicBool>,
) -> Result<Vec<SuggestionEvent>, String> {
    Err(UNAVAILABLE.into())
}

pub(crate) async fn set_suggestion_observation(
    _app: &tauri::AppHandle,
    _enabled: bool,
) -> Result<(), String> {
    Err(UNAVAILABLE.into())
}
